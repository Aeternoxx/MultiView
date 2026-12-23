use anyhow::{Result, bail, ensure};
use eframe::egui;
use gst::prelude::*;
use std::{
    sync::{Arc, Mutex, mpsc},
    thread,
    time::{Duration, Instant},
};

#[derive(Default)]
pub struct Output {
    pub rendered: u64,
    pub skipped: u64,
    pub size: [usize; 2],
    pub dropped: u64,
    pub jitter: f64,
    pub buffer: u32,
    pub direct: bool,
    pub d3d_memory: bool,
    pub ended: bool,
    pub recovering: bool,
    pub fps_limit: u32,
    pub visible: bool,
    window: usize,
    pacing: Pacing,
    pub presented: u64,
    pub image: Option<egui::ColorImage>,
    pub status: String,
    pub frames: u64,
    pub bytes: u64,
    pub last: Option<Instant>,
}

// Keep a fixed cadence across jitter and non-integral ratios (e.g. 50 to 30).
// A late frame never causes a burst to catch up with missed deadlines.
#[derive(Default)]
struct Pacing {
    next: Option<Instant>,
    limit: u32,
}
impl Pacing {
    fn accept(&mut self, now: Instant, limit: u32) -> bool {
        if limit == 0 {
            self.next = None;
            return true;
        }
        let period = Duration::from_secs_f64(1.0 / limit as f64);
        if self.limit == limit
            && let Some(next) = self.next
        {
            if now < next {
                return false;
            }
            self.next = Some(if now >= next + period {
                now + period
            } else {
                next + period
            });
        } else {
            self.limit = limit;
            self.next = Some(now + period);
        }
        true
    }
}

enum Control {
    Volume(f64),
    Retry,
}

pub struct Player {
    #[cfg(windows)]
    pub surface: Option<crate::surface::Surface>,
    pub drawn: bool,
    pub output: Arc<Mutex<Output>>,
    tx: mpsc::Sender<Control>,
    pub texture: Option<egui::TextureHandle>,
    volume: f64,
}

impl Player {
    pub fn start(
        url: String,
        ice: [String; 2],
        ctx: egui::Context,
        software: bool,
        compatibility: bool,
    ) -> Self {
        Self::open(url, ice, ctx, software, compatibility, false)
    }
    pub fn probe(url: String, ice: [String; 2], ctx: egui::Context, software: bool) -> Self {
        Self::open(url, ice, ctx, software, true, true)
    }
    fn open(
        url: String,
        ice: [String; 2],
        ctx: egui::Context,
        software: bool,
        compatibility: bool,
        probe: bool,
    ) -> Self {
        let (tx, rx) = mpsc::channel();
        #[cfg(windows)]
        let surface = if compatibility {
            None
        } else {
            crate::surface::Surface::new()
        };
        #[cfg(windows)]
        let window = surface.as_ref().map_or(0, |s| s.id());
        #[cfg(not(windows))]
        let window = {
            let _ = compatibility;
            0
        };
        let output = Arc::new(Mutex::new(Output {
            window,
            visible: false,
            ..Default::default()
        }));
        let target = output.clone();
        thread::spawn(move || {
            let mut cpu = software;
            let mut since = Instant::now();
            let mut volume = 0.;
            let mut retry = 1;
            loop {
                let frames = {
                    let mut out = target.lock().unwrap();
                    out.status = "Connexion WHEP…".into();
                    out.direct = false;
                    out.d3d_memory = false;
                    out.size = [0, 0];
                    out.last = None;
                    out.frames
                };
                let result = play(&url, &ice, &ctx, &target, &rx, &mut volume, cpu, probe);
                let error = match result {
                    Ok(SessionEnd::Retry) => continue,
                    Ok(SessionEnd::Stop) => break,
                    Err(error) => error,
                };
                let mut out = target.lock().unwrap();
                out.recovering = true;
                if out.frames > frames {
                    since = Instant::now();
                    retry = 1;
                }
                if out.direct
                    && (out.frames == frames || error.to_string().contains("d3d11videosink"))
                {
                    out.window = 0;
                    out.direct = false;
                    continue;
                }
                if !cpu
                    && (out.status.contains("d3d11") || out.status.contains("· va"))
                    && (out.frames == frames || error.to_string().contains("dec"))
                {
                    cpu = true;
                    continue;
                }
                if since.elapsed() >= Duration::from_secs(300) {
                    out.status = format!("{error} · arrêté");
                    out.ended = true;
                    break;
                }
                out.status = format!("{error} · reprise dans {retry} s");
                drop(out);
                let until = Instant::now() + Duration::from_secs(retry);
                loop {
                    match rx.recv_timeout(until.saturating_duration_since(Instant::now())) {
                        Ok(Control::Volume(v)) => volume = v,
                        Ok(Control::Retry) => break,
                        Err(mpsc::RecvTimeoutError::Disconnected) => return,
                        Err(_) => break,
                    }
                }
                retry = (retry * 2).min(15);
            }
        });
        Self {
            drawn: false,
            #[cfg(windows)]
            surface,
            output,
            tx,
            texture: None,
            volume: 0.,
        }
    }
    pub fn finish_frame(&mut self, limit: u32) {
        let mut out = self.output.lock().unwrap();
        if !self.drawn {
            out.image = None;
            out.pacing.next = None;
        }
        out.visible = self.drawn;
        out.fps_limit = limit;
        #[cfg(windows)]
        let direct = out.direct;
        drop(out);
        #[cfg(windows)]
        if (!self.drawn || !direct)
            && let Some(s) = &mut self.surface
        {
            s.hide()
        }
        self.drawn = false;
    }
    pub fn retry(&self) {
        let _ = self.tx.send(Control::Retry);
    }
    pub fn update(&mut self, ctx: &egui::Context, volume: f64) {
        if self.volume != volume {
            self.volume = volume;
            let _ = self.tx.send(Control::Volume(volume));
        }
        let image = self.output.lock().unwrap().image.take();
        if let Some(image) = image {
            if let Some(t) = &mut self.texture {
                t.set(image, egui::TextureOptions::LINEAR)
            } else {
                self.texture = Some(ctx.load_texture("video", image, egui::TextureOptions::LINEAR))
            }
        }
    }
}

struct Pipeline(gst::Pipeline);
impl Drop for Pipeline {
    fn drop(&mut self) {
        let _ = self.0.set_state(gst::State::Null);
    }
}

fn video_branch(
    codec: &str,
    cpu: bool,
    probe: bool,
    output: Arc<Mutex<Output>>,
    ctx: egui::Context,
) -> Result<gst::Bin> {
    ensure!(matches!(codec, "H265" | "H264"), "Codec inconnu");
    let name = codec.to_ascii_lowercase();
    #[cfg(windows)]
    let hardware = format!("d3d11{name}dec");
    #[cfg(target_os = "linux")]
    let hardware = format!("va{name}dec");
    let gpu = !cpu && gst::ElementFactory::find(&hardware).is_some();
    let decoder = if gpu {
        hardware
    } else {
        format!("avdec_{name}")
    };
    let conversion = if gpu && cfg!(windows) {
        "d3d11convert ! video/x-raw(memory:D3D11Memory),format=RGBA ! d3d11download"
    } else {
        "videoconvert"
    };
    let label = format!("{codec} · {decoder}");
    let decoder = if gpu {
        decoder
    } else {
        format!("{decoder} max-threads=4")
    };
    let window = output.lock().unwrap().window;
    let direct = window != 0 && gst::ElementFactory::find("d3d11videosink").is_some();
    let render = if probe {
        "fakesink sync=false async=false enable-last-sample=false".to_owned()
    } else if direct {
        "d3d11videosink name=display sync=false async=false enable-navigation-events=false enable-last-sample=false".to_owned()
    } else {
        format!(
            "{conversion} ! video/x-raw,format=RGBA ! appsink name=frames sync=false max-buffers=1 drop=true"
        )
    };
    let bin = gst::parse::bin_from_description(
        &format!(
            "queue ! rtp{name}depay request-keyframe=true ! {name}parse ! {decoder} ! \
         queue name=decoded leaky=downstream max-size-buffers=2 max-size-bytes=0 max-size-time=0 ! {render}"
        ),
        true,
    )?;
    #[cfg(windows)]
    if direct {
        use gst_video::prelude::*;
        let overlay = bin
            .by_name("display")
            .unwrap()
            .dynamic_cast::<gst_video::VideoOverlay>()
            .unwrap();
        // The UI owns this HWND for the session, including during detach.
        unsafe { overlay.set_window_handle(window) }
    }
    {
        let mut out = output.lock().unwrap();
        out.direct = direct;
        out.status = label;
    }
    // Drop before GPU conversion or readback. Hidden streams keep decoding
    // references so switching views never waits for the next keyframe.
    let stats = output.clone();
    let pad = bin.by_name("decoded").unwrap().static_pad("src").unwrap();
    pad.add_probe(
        gst::PadProbeType::BUFFER | gst::PadProbeType::EVENT_DOWNSTREAM,
        move |_, info| {
            let mut out = stats.lock().unwrap();
            if let Some(gst::EventView::Caps(event)) = info.event().map(|e| e.view()) {
                out.d3d_memory = event
                    .caps()
                    .features(0)
                    .is_some_and(|features| features.contains("memory:D3D11Memory"));
                if let Some(s) = event.caps().structure(0) {
                    out.size = ["width", "height"]
                        .map(|key| s.get::<i32>(key).unwrap_or_default() as usize);
                }
            }
            if info.buffer().is_none() {
                return gst::PadProbeReturn::Ok;
            }
            let now = Instant::now();
            out.last = Some(now);
            out.recovering = false;
            out.frames += 1;
            let limit = out.fps_limit;
            if !out.visible || !out.pacing.accept(now, limit) {
                return gst::PadProbeReturn::Drop;
            }
            out.presented += 1;
            gst::PadProbeReturn::Ok
        },
    );
    if direct || probe {
        return Ok(bin);
    }
    let sink = bin
        .by_name("frames")
        .unwrap()
        .downcast::<gst_app::AppSink>()
        .unwrap();
    sink.set_callbacks(
        gst_app::AppSinkCallbacks::builder()
            .new_sample(move |sink| {
                let sample = sink.pull_sample().map_err(|_| gst::FlowError::Eos)?;
                let caps = sample
                    .caps()
                    .and_then(|v| v.structure(0))
                    .ok_or(gst::FlowError::NotNegotiated)?;
                let dimension = |key: &str| {
                    caps.get::<i32>(key)
                        .map(|v| v as usize)
                        .map_err(|_| gst::FlowError::Error)
                };
                let size = [dimension("width")?, dimension("height")?];
                let map = sample
                    .buffer()
                    .ok_or(gst::FlowError::Error)?
                    .map_readable()
                    .map_err(|_| gst::FlowError::Error)?;
                if size[0].checked_mul(size[1]).and_then(|n| n.checked_mul(4)) != Some(map.len()) {
                    return Err(gst::FlowError::Error);
                }
                let image = egui::ColorImage::from_rgba_premultiplied(size, &map);
                let mut out = output.lock().unwrap();
                out.image = Some(image);
                drop(out);
                ctx.request_repaint();
                Ok(gst::FlowSuccess::Ok)
            })
            .build(),
    );
    Ok(bin)
}

enum SessionEnd {
    Retry,
    Stop,
}

fn play(
    url: &str,
    ice: &[String; 2],
    ctx: &egui::Context,
    output: &Arc<Mutex<Output>>,
    rx: &mpsc::Receiver<Control>,
    volume: &mut f64,
    cpu: bool,
    probe: bool,
) -> Result<SessionEnd> {
    let pipeline = Pipeline(gst::Pipeline::new());
    let p = &pipeline.0;
    let source = gst::ElementFactory::make("whepsrc")
        .property("whep-endpoint", url)
        .build()
        .map_err(|_| anyhow::anyhow!("Module WHEP absent"))?;
    let caps = "application/x-rtp,media=video,encoding-name=H265,payload=(int)104,clock-rate=(int)90000;application/x-rtp,media=video,encoding-name=H264,payload=(int)103,clock-rate=(int)90000,packetization-mode=(string)1";
    source.set_property("video-caps", caps.parse::<gst::Caps>()?);
    // MediaMTX can answer a video-only offer with a placeholder PCMU track.
    let audio_caps = concat!(
        "application/x-rtp,media=audio,encoding-name=OPUS,payload=(int)111,clock-rate=(int)48000,encoding-params=(string)2;",
        "application/x-rtp,media=audio,encoding-name=PCMU,payload=(int)0,clock-rate=(int)8000"
    );
    source.set_property("audio-caps", audio_caps.parse::<gst::Caps>()?);
    for (key, value) in ["stun-server", "turn-server"].into_iter().zip(ice) {
        if !value.is_empty() {
            source.set_property(key, value)
        }
    }
    let jitter = Arc::new(Mutex::new(Vec::new()));
    let buffers = jitter.clone();
    p.connect_deep_element_added(move |_, _, element| {
        if element
            .factory()
            .is_some_and(|f| f.name() == "rtpjitterbuffer")
        {
            buffers.lock().unwrap().push(element.downgrade());
        }
        if element
            .factory()
            .is_some_and(|factory| factory.name() == "webrtcbin")
        {
            element.set_property("latency", if cpu { 120u32 } else { 50u32 });
        }
    });
    p.add(&source)?;
    let weak = p.downgrade();
    let target = output.clone();
    let context = ctx.clone();
    let (errors, failed) = mpsc::channel();
    let initial = *volume;
    // The dynamic pad initially only advertises RTP. Wait for the negotiated
    // caps before selecting a depayloader, including for video-only sessions.
    source.connect_pad_added(move |_, pad| {
        let (weak, target, context, errors) = (
            weak.clone(),
            target.clone(),
            context.clone(),
            errors.clone(),
        );
        pad.add_probe(gst::PadProbeType::EVENT_DOWNSTREAM, move |pad, info| {
            let Some(gst::EventView::Caps(event)) = info.event().map(|event| event.view()) else {
                return gst::PadProbeReturn::Ok;
            };
            let Some(p) = weak.upgrade() else {
                return gst::PadProbeReturn::Remove;
            };
            let connect = || -> Result<()> {
                let caps = event.caps();
                let codec = caps
                    .structure(0)
                    .and_then(|s| s.get::<String>("encoding-name").ok())
                    .unwrap_or_default();
                let bin = if probe && matches!(codec.as_str(), "OPUS" | "PCMU") {
                    gst::parse::bin_from_description("fakesink async=false sync=false enable-last-sample=false", true)?
                } else if matches!(codec.as_str(),"OPUS"|"PCMU") {
                    let decode=if codec=="OPUS"{"rtpopusdepay ! opusdec"}else{"rtppcmudepay ! mulawdec"};
                    let chain=format!("queue ! {decode} ! audioconvert ! audioresample ! volume name=gain ! autoaudiosink");
                    let audio = gst::parse::bin_from_description(&chain, true)?;
                    audio
                        .by_name("gain")
                        .unwrap()
                        .set_property("volume", initial);
                    audio
                } else {
                    let stats = target.clone();
                    pad.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
                        if let Some(buf) = info.buffer() {
                            stats.lock().unwrap().bytes += buf.size() as u64;
                        }
                        gst::PadProbeReturn::Ok
                    });
                    video_branch(&codec, cpu, probe, target.clone(), context.clone())?
                };
                p.add(&bin)?;
                pad.link(&bin.static_pad("sink").unwrap())?;
                bin.sync_state_with_parent()?;
                Ok(())
            };
            if let Err(e) = connect() {
                #[cfg(test)]
                eprintln!("link {e}");
                let _ = errors.send(e);
            }
            gst::PadProbeReturn::Remove
        });
    });
    let bus = p.bus().unwrap();
    let start = Instant::now();
    let mut sample = start;
    p.set_state(gst::State::Playing)?;
    loop {
        if sample.elapsed() >= Duration::from_secs(1) {
            let display = p.by_name("display").or_else(|| p.by_name("frames"));
            if let Some(sink) = display {
                let stats = sink.property::<gst::Structure>("stats");
                let mut out = output.lock().unwrap();
                out.rendered = stats.get::<u64>("rendered").unwrap_or_default();
                out.skipped = stats.get::<u64>("dropped").unwrap_or_default();
            }
            sample = Instant::now();
            let mut lost = 0;
            let mut max_jitter = 0.;
            let mut latency = 0;
            for entry in jitter
                .lock()
                .unwrap()
                .iter()
                .filter_map(|weak| weak.upgrade())
            {
                let stats = entry.property::<gst::Structure>("stats");
                lost += stats.get::<u64>("num-lost").unwrap_or_default();
                max_jitter = f64::max(
                    max_jitter,
                    stats.get::<u64>("avg-jitter").unwrap_or_default() as f64 / 1e6,
                );
                latency = entry.property::<u32>("latency");
                if max_jitter > 40. && latency < 120 {
                    entry.set_property("latency", 120u32)
                } else if max_jitter < 15. && !cpu && latency != 50 {
                    entry.set_property("latency", 50u32)
                }
            }
            let mut out = output.lock().unwrap();
            out.dropped = lost;
            out.jitter = max_jitter;
            out.buffer = latency;
        }
        loop {
            match rx.try_recv() {
                Ok(Control::Volume(v)) => *volume = v,
                Ok(Control::Retry) => return Ok(SessionEnd::Retry),
                Err(mpsc::TryRecvError::Disconnected) => return Ok(SessionEnd::Stop),
                Err(mpsc::TryRecvError::Empty) => break,
            }
        }
        if let Some(gain) = p.by_name("gain") {
            if gain.property::<f64>("volume") != *volume {
                gain.set_property("volume", *volume)
            }
        }
        if failed.try_recv().is_ok() {
            bail!("Piste incompatible")
        }
        let last = output.lock().unwrap().last;
        if probe && last.is_some() {
            return Ok(SessionEnd::Stop);
        }
        let last = last.unwrap_or(start).max(start);
        if last.elapsed() > Duration::from_secs(15) {
            bail!("Vidéo absente")
        }
        if let Some(msg) = bus.timed_pop_filtered(
            gst::ClockTime::from_mseconds(50),
            &[gst::MessageType::Error, gst::MessageType::Eos],
        ) {
            if let gst::MessageView::Error(e) = msg.view() {
                #[cfg(test)]
                eprintln!("bus {e:?}");
                bail!(
                    "Erreur {}",
                    e.src().map(|s| s.name().to_string()).unwrap_or_default()
                )
            }
            bail!("Flux interrompu")
        }
    }
}

#[test]
fn cadence_is_bounded_and_recovers_after_a_pause() {
    let mut pacing = Pacing::default();
    let start = Instant::now();
    let count = (0..500)
        .filter(|i| pacing.accept(start + Duration::from_millis(i * 20), 30))
        .count();
    assert_eq!(count, 300);
    let resumed = start + Duration::from_secs(30);
    assert!(pacing.accept(resumed, 30));
    assert!(!pacing.accept(resumed + Duration::from_millis(1), 30));
    assert!(pacing.accept(resumed + Duration::from_millis(2), 0));
}
