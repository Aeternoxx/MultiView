use super::*;
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
use windows_sys::Win32::UI::WindowsAndMessaging::{GetParent, GetWindowTextW, IsWindowVisible};
use winit::platform::windows::EventLoopBuilderExtWindows;

struct Exercise {
    app: App,
    step: Arc<AtomicUsize>,
    since: Instant,
    last: u64,
}
impl eframe::App for Exercise {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        let step = self.step.load(Ordering::Relaxed);
        self.app.update(ctx, frame);
        ctx.request_repaint_after(Duration::from_millis(80));
        let tile = self.app.tiles.get_mut("camera").unwrap();
        let host = tile.player.surface.as_ref().unwrap().id() as _;
        let mut title = [0u16; 128];
        let (visible, len) = unsafe {
            (
                IsWindowVisible(host) != 0,
                GetWindowTextW(GetParent(host), title.as_mut_ptr(), 128),
            )
        };
        let parent = String::from_utf16_lossy(&title[..len as usize]);
        let out = tile.player.output.lock().unwrap();
        let expected = match step {
            1 => "MultiView · Test [camera]",
            2 => "MultiView Live",
            3 => "",
            _ => TITLE,
        };
        let ready = if step == 3 {
            !visible && !out.visible && self.since.elapsed() > Duration::from_secs(1)
        } else {
            visible && parent == expected && out.direct && out.rendered > self.last + 5
        };
        if self.since.elapsed() > Duration::from_secs(20) {
            eprintln!(
                "Timeout step {step}, parent {parent:?}, visible={visible}, {}, frames={}, rendered={}",
                out.status, out.frames, out.rendered
            );
            ctx.send_viewport_cmd(ViewportCommand::Close);
        } else if ready {
            println!(
                "step {step} · {parent:?} · {} frames · {} rendered · {} sent to display",
                out.frames, out.rendered, out.presented
            );
            self.last = out.rendered;
            self.since = Instant::now();
            self.step.fetch_add(1, Ordering::Relaxed);
            match step {
                0 => tile.detached = true,
                1 => {
                    tile.detached = false;
                    self.app.floating = true
                }
                2 => {
                    self.app.floating = false;
                    self.app.tab = 3
                }
                3 => self.app.tab = 1,
                _ => ctx.send_viewport_cmd(ViewportCommand::Close),
            }
        }
    }
}

#[test]
#[ignore = "uses native windows and local MediaMTX H265"]
fn windows() {
    if let Some(path) = std::env::var_os("MV_SCREENSHOTS") {
        return screenshots(path.into());
    }
    gst::init().unwrap();
    let step = Arc::new(AtomicUsize::new(0));
    let progress = step.clone();
    let options = eframe::NativeOptions {
        event_loop_builder: Some(Box::new(|builder| {
            builder.with_any_thread(true);
        })),
        viewport: ViewportBuilder::default().with_inner_size([850., 520.]),
        ..Default::default()
    };
    eframe::run_native(
        TITLE,
        options,
        Box::new(move |cc| {
            let mut app = App {
                logo: Some(theme::setup(&cc.egui_ctx)),
                tab: 1,
                ..Default::default()
            };
            app.library.software = std::env::var_os("MV_CPU").is_some();
            app.library.fps = 15;
            let stream = Stream {
                id: "camera".into(),
                name: "Test".into(),
                url: "http://127.0.0.1:18889/h265/whep".into(),
                ..Default::default()
            };
            app.library.streams.push(stream.clone());
            app.start(&stream, &cc.egui_ctx);
            Ok(Box::new(Exercise {
                app,
                step: progress,
                since: Instant::now(),
                last: 0,
            }))
        }),
    )
    .unwrap();
    assert_eq!(step.load(Ordering::Relaxed), 5);
}
fn screenshots(path: std::path::PathBuf) {
    struct Gallery(App, std::path::PathBuf, usize, usize);
    impl eframe::App for Gallery {
        fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
            self.0.update(ctx, frame);
            ctx.request_repaint();
            self.3 += 1;
            if self.3 == 8 {
                ctx.send_viewport_cmd(ViewportCommand::Screenshot(Default::default()));
            }
            if let Some(image) = ctx.input(|i| {
                i.events.iter().find_map(|e| {
                    if let egui::Event::Screenshot { image, .. } = e {
                        Some(image.clone())
                    } else {
                        None
                    }
                })
            }) {
                let data: Vec<_> = image.pixels.iter().flat_map(|p| p.to_array()).collect();
                image::save_buffer(
                    self.1.join(format!("view-{}.png", self.2)),
                    &data,
                    image.width() as u32,
                    image.height() as u32,
                    image::ColorType::Rgba8,
                )
                .unwrap();
                self.2 += 1;
                self.3 = 0;
                match self.2 {
                    1 => self.0.editor = true,
                    2 => {
                        self.0.editor = false;
                        self.0.settings = true
                    }
                    3 => {
                        self.0.settings = false;
                        self.0.library.streams.clear();
                    }
                    4 => {
                        self.0.tab = 1;
                        ctx.send_viewport_cmd(ViewportCommand::InnerSize(egui::vec2(690., 490.)));
                    }
                    _ => ctx.send_viewport_cmd(ViewportCommand::Close),
                }
            }
        }
    }
    let options = eframe::NativeOptions {
        event_loop_builder: Some(Box::new(|builder| {
            builder.with_any_thread(true);
        })),
        viewport: ViewportBuilder::default().with_inner_size([1180., 700.]),
        ..Default::default()
    };
    eframe::run_native(
        TITLE,
        options,
        Box::new(move |cc| {
            let mut app = App {
                logo: Some(theme::setup(&cc.egui_ctx)),
                ..Default::default()
            };
            for (i, name) in [
                "Alex", "Sophie", "Max", "Théo", "Camille", "Jules", "Léo", "Emma",
            ]
            .iter()
            .enumerate()
            {
                let url = format!("https://video.example.org/{i}/whep");
                app.availability
                    .insert(url.clone(), (i % 3 != 2, Instant::now()));
                if i == 1 || i == 4 {
                    app.selected.insert(i.to_string());
                }
                app.library.streams.push(Stream {
                    id: i.to_string(),
                    name: name.to_string(),
                    url,
                    ..Default::default()
                });
            }
            Ok(Box::new(Gallery(app, path, 0, 0)))
        }),
    )
    .unwrap();
}
