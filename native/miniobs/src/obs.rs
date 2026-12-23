use anyhow::{bail, Context, Result};
use libloading::Library;
use miniobs::config::{selection_key, source_id, Config, SourceMix};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    ffi::{c_char, c_void, CStr, CString},
    path::{Path, PathBuf},
    ptr::null_mut,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND, RECT},
    Graphics::{
        Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
        Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST},
    },
    System::{
        LibraryLoader::SetDllDirectoryW,
        Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION},
    },
    UI::{
        HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2},
        WindowsAndMessaging::{
            GetClassNameW, GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId, IsIconic,
            IsWindowVisible,
        },
    },
};

type Handle = *mut c_void;

#[repr(C)]
struct VideoInfo {
    graphics_module: *const c_char,
    fps_num: u32,
    fps_den: u32,
    base_width: u32,
    base_height: u32,
    output_width: u32,
    output_height: u32,
    output_format: i32,
    adapter: u32,
    gpu_conversion: bool,
    colorspace: i32,
    range: i32,
    scale_type: i32,
}

#[repr(C)]
struct AudioInfo {
    samples_per_sec: u32,
    speakers: i32,
    max_buffering_ms: u32,
    fixed_buffering: bool,
}

#[repr(C)]
struct Vec2 {
    x: f32,
    y: f32,
}

#[repr(C)]
struct SceneTransform {
    pos: Vec2,
    rotation: f32,
    scale: Vec2,
    alignment: u32,
    bounds_type: i32,
    bounds_alignment: u32,
    bounds: Vec2,
    crop_to_bounds: bool,
}

#[repr(C)]
struct SceneCrop {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
struct RawVideo {
    data: [*mut u8; 8],
    linesize: [u32; 8],
    timestamp: u64,
}

#[repr(C)]
struct VideoScale {
    format: i32,
    width: u32,
    height: u32,
    range: i32,
    colorspace: i32,
}

struct Preview {
    width: u32,
    height: u32,
    frame: Mutex<Option<Vec<u8>>>,
}

unsafe extern "C" fn preview_frame(data: Handle, frame: *mut RawVideo) {
    if data.is_null() || frame.is_null() {
        return;
    }
    let preview = &*(data as *const Preview);
    let raw = &*frame;
    let row = preview.width as usize * 4;
    if raw.data[0].is_null() || (raw.linesize[0] as usize) < row {
        return;
    }
    let Ok(mut latest) = preview.frame.try_lock() else {
        return;
    };
    let size = row * preview.height as usize;
    let mut bmp = vec![0u8; 54 + size];
    bmp[0..2].copy_from_slice(b"BM");
    bmp[2..6].copy_from_slice(&((54 + size) as u32).to_le_bytes());
    bmp[10..14].copy_from_slice(&54u32.to_le_bytes());
    bmp[14..18].copy_from_slice(&40u32.to_le_bytes());
    bmp[18..22].copy_from_slice(&preview.width.to_le_bytes());
    bmp[22..26].copy_from_slice(&(-(preview.height as i32)).to_le_bytes());
    bmp[26..28].copy_from_slice(&1u16.to_le_bytes());
    bmp[28..30].copy_from_slice(&32u16.to_le_bytes());
    for y in 0..preview.height as usize {
        let src = std::slice::from_raw_parts(raw.data[0].add(y * raw.linesize[0] as usize), row);
        bmp[54 + y * row..54 + (y + 1) * row].copy_from_slice(src);
    }
    *latest = Some(bmp);
}

macro_rules! obs_api {
    ($($name:ident($($arg:ty),*) $(-> $ret:ty)?;)*) => {
        struct Api {
            $($name: unsafe extern "C" fn($($arg),*) $(-> $ret)?,)*
            _library: Library,
        }
        impl Api {
            unsafe fn load(path: &Path) -> Result<Self> {
                let library = Library::new(path)
                    .with_context(|| format!("Chargement de {}", path.display()))?;
                Ok(Self {
                    $($name: *library.get(concat!(stringify!($name), "\0").as_bytes())
                        .with_context(|| concat!("Export OBS manquant : ", stringify!($name)))?,)*
                    _library: library,
                })
            }
        }
    };
}

obs_api! {
    obs_startup(*const c_char, *const c_char, Handle) -> bool;
    obs_shutdown();
    obs_wait_for_destroy_queue() -> bool;
    obs_get_version_string() -> *const c_char;
    obs_add_data_path(*const c_char);
    obs_reset_video(*mut VideoInfo) -> i32;
    obs_reset_audio2(*const AudioInfo) -> bool;
    obs_set_video_levels(f32, f32);
    obs_set_audio_monitoring_device(*const c_char, *const c_char) -> bool;
    obs_open_module(*mut Handle, *const c_char, *const c_char) -> i32;
    obs_init_module(Handle) -> bool;
    obs_post_load_modules();
    obs_get_source_properties(*const c_char) -> Handle;
    obs_properties_get(Handle, *const c_char) -> Handle;
    obs_properties_destroy(Handle);
    obs_property_list_item_count(Handle) -> usize;
    obs_property_list_item_name(Handle, usize) -> *const c_char;
    obs_property_list_item_string(Handle, usize) -> *const c_char;
    obs_property_list_item_disabled(Handle, usize) -> bool;
    obs_data_create_from_json(*const c_char) -> Handle;
    obs_data_release(Handle);
    obs_source_create_private(*const c_char, *const c_char, Handle) -> Handle;
    obs_source_release(Handle);
    obs_source_update(Handle, Handle);
    obs_source_get_width(Handle) -> u32;
    obs_source_get_base_width(Handle) -> u32;
    obs_source_set_audio_mixers(Handle, u32);
    obs_source_set_volume(Handle, f32);
    obs_source_set_muted(Handle, bool);
    obs_source_set_sync_offset(Handle, i64);
    obs_source_filter_add(Handle, Handle);
    obs_source_set_enabled(Handle, bool);
    obs_source_get_type(Handle) -> i32;
    obs_filter_get_parent(Handle) -> Handle;
    obs_set_output_source(u32, Handle);
    obs_scene_create_private(*const c_char) -> Handle;
    obs_scene_add(Handle, Handle) -> Handle;
    obs_scene_get_source(Handle) -> Handle;
    obs_scene_release(Handle);
    obs_sceneitem_set_alignment(Handle, u32);
    obs_sceneitem_set_visible(Handle, bool) -> bool;
    obs_sceneitem_set_bounds(Handle, *const Vec2);
    obs_sceneitem_set_bounds_type(Handle, i32);
    obs_sceneitem_set_bounds_alignment(Handle, u32);
    obs_sceneitem_set_info2(Handle, *const SceneTransform);
    obs_sceneitem_set_crop(Handle, *const SceneCrop);
    obs_sceneitem_set_scale_filter(Handle, i32);
    obs_sceneitem_set_blending_method(Handle, i32);
    obs_sceneitem_set_blending_mode(Handle, i32);
    obs_service_create(*const c_char, *const c_char, Handle, Handle) -> Handle;
    obs_service_release(Handle);
    obs_service_apply_encoder_settings(Handle, Handle, Handle);
    obs_video_encoder_create(*const c_char, *const c_char, Handle, Handle) -> Handle;
    obs_audio_encoder_create(*const c_char, *const c_char, Handle, usize, Handle) -> Handle;
    obs_encoder_release(Handle);
    obs_encoder_set_video(Handle, Handle);
    obs_encoder_set_audio(Handle, Handle);
    obs_get_video() -> Handle;
    obs_get_audio() -> Handle;
    obs_output_create(*const c_char, *const c_char, Handle, Handle) -> Handle;
    obs_output_release(Handle);
    obs_output_set_video_encoder(Handle, Handle);
    obs_output_set_audio_encoder(Handle, Handle, usize);
    obs_output_set_service(Handle, Handle);
    obs_output_set_reconnect_settings(Handle, i32, i32);
    obs_output_start(Handle) -> bool;
    obs_output_initialize_encoders(Handle, u32) -> bool;
    obs_output_get_signal_handler(Handle) -> Handle;
    signal_handler_connect(Handle, *const c_char, unsafe extern "C" fn(Handle, Handle), Handle);
    obs_output_stop(Handle);
    obs_output_force_stop(Handle);
    obs_output_active(Handle) -> bool;
    obs_output_reconnecting(Handle) -> bool;
    obs_output_get_total_bytes(Handle) -> u64;
    obs_output_get_last_error(Handle) -> *const c_char;
    obs_add_raw_video_callback2(*const VideoScale, u32, unsafe extern "C" fn(Handle, *mut RawVideo), Handle);
    obs_remove_raw_video_callback(unsafe extern "C" fn(Handle, *mut RawVideo), Handle);
}

fn c(text: &str) -> CString {
    CString::new(text).expect("Chaîne OBS contenant un caractère nul")
}

fn obs_path(path: &Path) -> CString {
    c(&path.to_string_lossy().replace('\\', "/"))
}

unsafe fn string(ptr: *const c_char) -> String {
    if ptr.is_null() {
        String::new()
    } else {
        CStr::from_ptr(ptr).to_string_lossy().into_owned()
    }
}

fn required(handle: Handle, name: &str) -> Result<Handle> {
    if handle.is_null() {
        bail!("OBS : impossible de créer {name}");
    }
    Ok(handle)
}

#[derive(Clone, Debug, serde::Serialize, PartialEq, Eq)]
pub struct CaptureWindow {
    pub label: String,
    pub value: String,
}

pub fn find_window<'a>(
    windows: &'a [CaptureWindow],
    saved: &str,
    priority: i64,
) -> Option<&'a CaptureWindow> {
    if saved.is_empty() {
        return None;
    }
    if let Some(window) = windows.iter().find(|w| w.value.eq_ignore_ascii_case(saved)) {
        return Some(window);
    }
    let saved_parts: Vec<_> = saved.split(':').collect();
    if saved_parts.len() != 3 {
        return None;
    }
    if let Some(window) = windows.iter().find(|w| {
        let parts: Vec<_> = w.value.split(':').collect();
        parts.len() == 3
            && parts[0].trim().eq_ignore_ascii_case(saved_parts[0].trim())
            && parts[2].eq_ignore_ascii_case(saved_parts[2])
    }) {
        return Some(window);
    }
    let mut matching = windows.iter().filter(|w| {
        let parts: Vec<_> = w.value.split(':').collect();
        parts.len() == 3
            && match priority {
                2 => parts[2].eq_ignore_ascii_case(saved_parts[2]),
                0 => parts[1].eq_ignore_ascii_case(saved_parts[1]),
                _ => false,
            }
    });
    let candidate = matching.next()?;
    // If several windows of the executable/class exist, let the user choose.
    matching.next().is_none().then_some(candidate)
}

// Use the visible frame in physical pixels so a maximized window on the work
// area is not treated as fullscreen, even on a scaled or secondary monitor.
fn fullscreen_window(window: HWND) -> Option<String> {
    unsafe {
        if window.is_null() || IsWindowVisible(window) == 0 || IsIconic(window) != 0 {
            return None;
        }
        let mut frame: RECT = std::mem::zeroed();
        if DwmGetWindowAttribute(
            window,
            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            (&mut frame as *mut RECT).cast(),
            std::mem::size_of::<RECT>() as u32,
        ) < 0
        {
            return None;
        }
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        let dpi = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let monitor_available = GetMonitorInfoW(
            MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST),
            &mut info,
        );
        if !dpi.is_null() {
            SetThreadDpiAwarenessContext(dpi);
        }
        if monitor_available == 0 {
            return None;
        }
        let monitor = info.rcMonitor;
        if ![
            frame.left - monitor.left,
            frame.top - monitor.top,
            frame.right - monitor.right,
            frame.bottom - monitor.bottom,
        ]
        .iter()
        .all(|difference| difference.abs() <= 2)
        {
            return None;
        }
        let mut title = [0u16; 1024];
        let mut class = [0u16; 256];
        let title_len = GetWindowTextW(window, title.as_mut_ptr(), title.len() as i32);
        let class_len = GetClassNameW(window, class.as_mut_ptr(), class.len() as i32);
        if title_len <= 0 || class_len <= 0 {
            return None;
        }
        let title = String::from_utf16_lossy(&title[..title_len as usize]);
        let class = String::from_utf16_lossy(&class[..class_len as usize]);
        if matches!(
            class.as_str(),
            "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
        ) {
            return None;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(window, &mut pid);
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut path = vec![0u16; 32768];
        let mut length = path.len() as u32;
        let success = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut length);
        CloseHandle(process);
        if success == 0 {
            return None;
        }
        let path = String::from_utf16_lossy(&path[..length as usize]);
        let exe = Path::new(&path).file_name()?.to_str()?;
        if exe.eq_ignore_ascii_case("MultiView.exe")
            || exe.eq_ignore_ascii_case("miniobs-worker.exe")
        {
            return None;
        }
        let escape = |part: &str| part.replace('#', "#22").replace(':', "#3A");
        Some(format!(
            "{}:{}:{}",
            escape(&title),
            escape(&class),
            escape(exe)
        ))
    }
}

struct FullscreenCapture {
    item: Handle,
    window: HWND,
    target: String,
    next_check: Instant,
}

struct DisplayFallback {
    source: Handle,
    name: String,
    monitor: String,
    missing_since: Option<Instant>,
    switched: bool,
}

pub struct Engine {
    api: Api,
    initialized: bool,
    source: Handle,
    scene: Handle,
    service: Handle,
    video_encoder: Handle,
    audio_encoder: Handle,
    output: Handle,
    stopped: Box<AtomicBool>,
    preview: Option<Box<Preview>>,
    fullscreen: Option<FullscreenCapture>,
    // Borrowed from scene items. Their owning scene keeps the sources alive.
    composition_sources: Vec<(String, Handle)>,
    display_fallbacks: Vec<DisplayFallback>,
    wgc_monitors: HashSet<String>,
}

unsafe extern "C" fn output_stopped(data: Handle, _: Handle) {
    (*(data as *const AtomicBool)).store(true, Ordering::Release);
}

impl Engine {
    pub fn new(config: &Config, state: &Path) -> Result<Self> {
        let root = config
            .obs_path
            .canonicalize()
            .context("Installation OBS introuvable")?;
        // Avoid extended-length path prefixes because OBS's module loader uses UTF-8 paths.
        let root = PathBuf::from(root.to_string_lossy().trim_start_matches(r"\\?\"));
        let bin = root.join("bin").join("64bit");
        let wide: Vec<u16> = bin.to_string_lossy().encode_utf16().chain([0]).collect();
        std::fs::create_dir_all(state)?;
        // OBS locates its hardware capability probes beside the host executable.
        // Copy the installed, matching probes there and provide their DLL search path.
        let exe = std::env::current_exe()?;
        let host = exe.parent().context("Dossier de MiniOBS introuvable")?;
        for name in ["obs-nvenc-test.exe", "obs-amf-test.exe"] {
            let source = bin.join(name);
            let destination = host.join(name);
            if source.is_file() && source != destination {
                let bytes = std::fs::read(&source)?;
                if std::fs::read(&destination).ok().as_deref() != Some(&bytes) {
                    std::fs::write(&destination, bytes)?;
                }
            }
        }
        let mut search = vec![bin.clone()];
        search.extend(
            std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
                .filter(|path| path != &bin),
        );
        std::env::set_var("PATH", std::env::join_paths(search)?);
        unsafe {
            if SetDllDirectoryW(wide.as_ptr()) == 0 {
                bail!("Impossible de configurer le chargement des DLL OBS.");
            }
            // Some OBS modules launch encoder/graphics helper executables relative to this directory.
            std::env::set_current_dir(&bin)?;
            let api = Api::load(&bin.join("obs.dll"))?;
            let version = string((api.obs_get_version_string)());
            if !version.starts_with("33.") {
                bail!("Version OBS non prise en charge : {version}. OBS Studio 33 x64 est requis.");
            }
            let mut engine = Self {
                api,
                initialized: false,
                source: null_mut(),
                scene: null_mut(),
                service: null_mut(),
                video_encoder: null_mut(),
                audio_encoder: null_mut(),
                output: null_mut(),
                stopped: Box::new(AtomicBool::new(true)),
                preview: None,
                fullscreen: None,
                composition_sources: Vec::new(),
                display_fallbacks: Vec::new(),
                wgc_monitors: HashSet::new(),
            };
            if !(engine.api.obs_startup)(c("fr-FR").as_ptr(), obs_path(state).as_ptr(), null_mut())
            {
                bail!("Impossible d'initialiser libobs.");
            }
            engine.initialized = true;
            (engine.api.obs_add_data_path)(obs_path(&root.join("data/libobs")).as_ptr());
            engine.initialize_media(config)?;
            for name in [
                "win-wasapi",
                "win-capture",
                "obs-filters",
                "obs-ffmpeg",
                "obs-nvenc",
                "obs-webrtc",
            ] {
                engine.load_module(&root, name)?;
            }
            if config.stream.video_encoder == "obs_x264" {
                engine.load_module(&root, "obs-x264")?;
            }
            // These optional OBS modules provide additional audio filters.
            for name in ["nv-filters", "obs-vst"] {
                if let Err(error) = engine.load_module(&root, name) {
                    println!("Module de filtres facultatif {name} : {error}");
                }
            }
            #[cfg(test)]
            engine.load_module(&root, "image-source")?;
            (engine.api.obs_post_load_modules)();
            Ok(engine)
        }
    }

    unsafe fn initialize_media(&self, config: &Config) -> Result<()> {
        let v = &config.video;
        let graphics = c("libobs-d3d11");
        let mut video = VideoInfo {
            graphics_module: graphics.as_ptr(),
            fps_num: v.fps,
            fps_den: v.fps_den,
            base_width: v.base_width,
            base_height: v.base_height,
            output_width: v.output_width,
            output_height: v.output_height,
            output_format: 2, // NV12
            adapter: v.adapter,
            gpu_conversion: true,
            colorspace: match v.color_space.as_str() {
                "Rec.601" => 1,
                "sRGB" => 3,
                _ => 2,
            },
            range: if v.color_range == "full" { 2 } else { 1 },
            scale_type: match v.scale_filter.as_str() {
                "point" => 1,
                "bicubic" => 2,
                "bilinear" => 3,
                "area" => 5,
                _ => 4,
            },
        };
        let status = (self.api.obs_reset_video)(&mut video);
        if status != 0 {
            bail!("Initialisation Direct3D 11 impossible (code {status}).");
        }
        let audio = AudioInfo {
            samples_per_sec: config.audio.sample_rate,
            speakers: 2, // stereo
            max_buffering_ms: if config.audio.low_latency_buffering {
                20
            } else {
                0
            },
            fixed_buffering: config.audio.low_latency_buffering,
        };
        if !(self.api.obs_reset_audio2)(&audio) {
            bail!("Initialisation du moteur audio impossible.");
        }
        (self.api.obs_set_video_levels)(v.sdr_white_level, v.hdr_nominal_peak_level);
        (self.api.obs_set_audio_monitoring_device)(
            c(&config.audio.monitoring_device).as_ptr(),
            c(&config.audio.monitoring_device).as_ptr(),
        );
        Ok(())
    }

    unsafe fn load_module(&self, root: &Path, name: &str) -> Result<()> {
        let core = root.join("core").join(name);
        let (dll, data) = if core.is_dir() {
            (core.join(format!("{name}.dll")), core.join("data"))
        } else {
            (
                root.join("obs-plugins/64bit").join(format!("{name}.dll")),
                root.join("data/obs-plugins").join(name),
            )
        };
        let mut handle = null_mut();
        let status = (self.api.obs_open_module)(
            &mut handle,
            obs_path(&dll).as_ptr(),
            obs_path(&data).as_ptr(),
        );
        if status != 0 || handle.is_null() || !(self.api.obs_init_module)(handle) {
            bail!("Module OBS {name} indisponible (code {status}).");
        }
        Ok(())
    }

    pub fn version(&self) -> String {
        unsafe { string((self.api.obs_get_version_string)()) }
    }

    pub fn targets(&self, source_id: &str, key: &str) -> Result<Vec<CaptureWindow>> {
        unsafe {
            let properties = required(
                (self.api.obs_get_source_properties)(c(source_id).as_ptr()),
                "les propriétés de capture",
            )?;
            let property = (self.api.obs_properties_get)(properties, c(key).as_ptr());
            if property.is_null() {
                (self.api.obs_properties_destroy)(properties);
                bail!("La liste des cibles de capture OBS est indisponible.");
            }
            let mut windows = Vec::new();
            for i in 0..(self.api.obs_property_list_item_count)(property) {
                if (self.api.obs_property_list_item_disabled)(property, i) {
                    continue;
                }
                let value = string((self.api.obs_property_list_item_string)(property, i));
                if !value.is_empty() && value != "DUMMY" {
                    windows.push(CaptureWindow {
                        label: string((self.api.obs_property_list_item_name)(property, i)),
                        value,
                    });
                }
            }
            (self.api.obs_properties_destroy)(properties);
            windows.sort_by_key(|w| w.label.to_lowercase());
            Ok(windows)
        }
    }

    unsafe fn create_source(&self, id: &str, name: &str, settings: &Value) -> Result<Handle> {
        let data = self.api.data(settings)?;
        required(
            (self.api.obs_source_create_private)(c(id).as_ptr(), c(name).as_ptr(), data.handle),
            name,
        )
    }

    unsafe fn create_capture_source(
        &mut self,
        id: &str,
        name: &str,
        mut settings: Value,
    ) -> Result<Handle> {
        let filters = settings.as_object_mut().unwrap().remove("_miniobs_filters");
        let monitor = settings["monitor_id"].as_str().unwrap_or("").to_owned();
        if id == "monitor_capture" && self.wgc_monitors.contains(&monitor) {
            settings["method"] = json!(2);
            println!("Capture écran '{name}': réutilisation de WGC après échec DXGI précédent");
        }
        #[cfg(test)]
        let id = if settings["test_color"].is_u64() {
            settings = json!({"color":settings["test_color"],"width":640,"height":360});
            "color_source_v3"
        } else {
            id
        };
        let source = self.create_source(id, name, &settings)?;
        if let Some(filters) = filters.as_ref().and_then(Value::as_array) {
            if let Err(error) = self.attach_filters(source, filters) {
                (self.api.obs_source_release)(source);
                return Err(error);
            }
        }
        if id == "monitor_capture" && settings["method"].as_i64() != Some(2) {
            self.display_fallbacks.push(DisplayFallback {
                source,
                name: name.to_owned(),
                monitor,
                missing_since: None,
                switched: false,
            });
        }
        Ok(source)
    }

    unsafe fn attach_filters(&self, source: Handle, filters: &[Value]) -> Result<()> {
        // OBS saves filters in the order expected by obs_source_filter_add.
        for filter in filters {
            let id = filter["id"].as_str().unwrap_or("");
            let name = filter["name"].as_str().unwrap_or("Filtre OBS");
            let enabled = filter["enabled"] != false;
            let handle = match self.create_source(id, name, &filter["settings"]) {
                Ok(handle) => handle,
                Err(error) if !enabled => {
                    println!("Filtre OBS désactivé indisponible : {name} ({id}) · {error}");
                    continue;
                }
                Err(error) => return Err(error),
            };
            // OBS can create a placeholder when the registered type is absent.
            // Do not attach a non-filter or silently drop a required filter.
            let is_filter = (self.api.obs_source_get_type)(handle) == 1;
            if is_filter {
                (self.api.obs_source_set_enabled)(handle, enabled);
                (self.api.obs_source_filter_add)(source, handle);
            }
            let attached = is_filter && (self.api.obs_filter_get_parent)(handle) == source;
            (self.api.obs_source_release)(handle);
            if !attached {
                if enabled {
                    bail!("Filtre OBS indisponible ou incompatible : {name} ({id})");
                }
                println!("Filtre OBS désactivé indisponible : {name} ({id})");
            }
        }
        Ok(())
    }

    pub fn prepare(&mut self, config: &Config, window: &str, activate_capture: bool) -> Result<()> {
        self.clear();
        let result = unsafe { self.prepare_inner(config, window, activate_capture) };
        if result.is_err() {
            self.clear();
        }
        result
    }

    /// Stage a new private scene while channel 0 still owns the old one.
    /// No output, encoder, audio channel or preview callback is restarted.
    pub fn switch_scene(
        &mut self,
        config: &Config,
        window: &str,
        persist: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        if self.output.is_null() || self.stopped() {
            bail!("Aucune diffusion en cours.");
        }
        let mut scene = std::mem::replace(&mut self.scene, null_mut());
        let mut source = std::mem::replace(&mut self.source, null_mut());
        let fullscreen = self.fullscreen.take();
        let composition_sources = std::mem::take(&mut self.composition_sources);
        let display_fallbacks = std::mem::take(&mut self.display_fallbacks);
        unsafe {
            let result = self
                .prepare_scene(config, window, false, false)
                .and_then(|_| {
                    required(
                        (self.api.obs_scene_get_source)(self.scene),
                        "la nouvelle scène",
                    )
                })
                .and_then(|next| {
                    persist()?;
                    (self.api.obs_set_output_source)(0, next);
                    Ok(())
                });
            if result.is_err() {
                std::mem::swap(&mut self.scene, &mut scene);
                std::mem::swap(&mut self.source, &mut source);
                self.fullscreen = fullscreen;
                self.composition_sources = composition_sources;
                self.display_fallbacks = display_fallbacks;
            }
            if !scene.is_null() {
                (self.api.obs_scene_release)(scene);
            }
            if !source.is_null() {
                (self.api.obs_source_release)(source);
            }
            result
        }
    }

    unsafe fn prepare_scene(
        &mut self,
        config: &Config,
        window: &str,
        activate_capture: bool,
        preview_only: bool,
    ) -> Result<()> {
        if config.capture_mode() == "composition" {
            return self.prepare_composition(config, activate_capture, preview_only);
        }
        let mut settings = config.capture.clone();
        let automatic = config.capture_mode() == "application_fullscreen";
        let key = config.selection_key().unwrap_or("window");
        settings[key] = json!(window);
        if config.source_id() != "game_capture" {
            settings.as_object_mut().unwrap().remove("capture_mode");
        }
        if automatic {
            settings["window"] = json!("");
            settings["priority"] = json!(1); // OBS requires a matching title.
            settings["method"] = json!(2); // Windows Graphics Capture.
        }
        if preview_only {
            settings["capture_audio"] = json!(false);
        }
        self.source = self.create_capture_source(config.source_id(), "Capture", settings)?;
        self.apply_audio_mix(self.source, config, "capture");
        self.scene = required(
            (self.api.obs_scene_create_private)(c("MiniOBS").as_ptr()),
            "la scène",
        )?;
        let item = required(
            (self.api.obs_scene_add)(self.scene, self.source),
            "la capture dans la scène",
        )?;
        if automatic {
            (self.api.obs_sceneitem_set_visible)(item, false);
            self.fullscreen = Some(FullscreenCapture {
                item,
                window: null_mut(),
                target: String::new(),
                next_check: Instant::now(),
            });
        }
        // Center the capture in the canvas. On a 3440x1440 source, fill reproduces the OBS scene's central crop.
        (self.api.obs_sceneitem_set_alignment)(item, 5); // top-left origin
        (self.api.obs_sceneitem_set_bounds_alignment)(item, 0); // center
        let bounds = Vec2 {
            x: config.video.base_width as f32,
            y: config.video.base_height as f32,
        };
        (self.api.obs_sceneitem_set_bounds)(item, &bounds);
        (self.api.obs_sceneitem_set_bounds_type)(
            item,
            if config.video.framing == "fill" { 3 } else { 2 },
        );
        if activate_capture {
            (self.api.obs_set_output_source)(0, (self.api.obs_scene_get_source)(self.scene));
        }
        Ok(())
    }

    unsafe fn prepare_composition(
        &mut self,
        config: &Config,
        activate_capture: bool,
        preview_only: bool,
    ) -> Result<()> {
        let items = config.composition_items()?;
        self.scene = required(
            (self.api.obs_scene_create_private)(c("MiniOBS composition").as_ptr()),
            "la composition",
        )?;
        for item in items {
            let existing = self
                .composition_sources
                .iter()
                .find(|(name, _)| name == &item.name)
                .map(|(_, source)| *source);
            let scene_item = if let Some(source) = existing {
                required((self.api.obs_scene_add)(self.scene, source), &item.name)?
            } else {
                let mut settings = item.capture;
                let mode = settings["capture_mode"]
                    .as_str()
                    .unwrap_or("window")
                    .to_owned();
                let id = source_id(&mode);
                if let Some(key) = selection_key(&mode) {
                    let saved = settings[key].as_str().unwrap_or("");
                    if let Ok(targets) = self.targets(id, key) {
                        let target = if mode == "display" {
                            targets
                                .iter()
                                .find(|target| target.value.eq_ignore_ascii_case(saved))
                        } else {
                            find_window(
                                &targets,
                                saved,
                                settings["priority"]
                                    .as_i64()
                                    .unwrap_or(if id == "game_capture" { 2 } else { 0 }),
                            )
                        };
                        if let Some(target) = target {
                            settings[key] = json!(target.value);
                        }
                    }
                }
                if id != "game_capture" {
                    settings.as_object_mut().unwrap().remove("capture_mode");
                }
                if preview_only {
                    settings["capture_audio"] = json!(false);
                }
                let source = self.create_capture_source(id, &item.name, settings)?;
                self.apply_mix(source, &item.mix);
                let added = (self.api.obs_scene_add)(self.scene, source);
                // obs_scene_add retains the source when it succeeds.
                (self.api.obs_source_release)(source);
                let added = required(added, &item.name)?;
                self.composition_sources.push((item.name, source));
                added
            };
            self.apply_transform(scene_item, &item.transform);
        }
        if activate_capture {
            (self.api.obs_set_output_source)(0, (self.api.obs_scene_get_source)(self.scene));
        }
        Ok(())
    }

    unsafe fn apply_transform(&self, item: Handle, value: &Value) {
        let vec = |key: &str, fallback: f32| Vec2 {
            x: value[key]["x"].as_f64().map_or(fallback, |v| v as f32),
            y: value[key]["y"].as_f64().map_or(fallback, |v| v as f32),
        };
        let transform = SceneTransform {
            pos: vec("pos", 0.),
            rotation: value["rot"].as_f64().unwrap_or(0.) as f32,
            scale: vec("scale", 1.),
            alignment: value["align"].as_u64().unwrap_or(5) as u32,
            bounds_type: value["bounds_type"].as_i64().unwrap_or(0).clamp(0, 6) as i32,
            bounds_alignment: value["bounds_align"].as_u64().unwrap_or(0) as u32,
            bounds: vec("bounds", 0.),
            crop_to_bounds: value["bounds_crop"].as_bool().unwrap_or(false),
        };
        let crop_value =
            |key: &str| value[key].as_i64().unwrap_or(0).clamp(0, i32::MAX as i64) as i32;
        let crop = SceneCrop {
            left: crop_value("crop_left"),
            top: crop_value("crop_top"),
            right: crop_value("crop_right"),
            bottom: crop_value("crop_bottom"),
        };
        (self.api.obs_sceneitem_set_crop)(item, &crop);
        (self.api.obs_sceneitem_set_info2)(item, &transform);
        let filter = match value["scale_filter"].as_str() {
            Some("point") => 1,
            Some("bicubic") => 2,
            Some("bilinear") => 3,
            Some("lanczos") => 4,
            Some("area") => 5,
            _ => 0,
        };
        (self.api.obs_sceneitem_set_scale_filter)(item, filter);
        (self.api.obs_sceneitem_set_blending_method)(
            item,
            i32::from(value["blend_method"] == "srgb_off"),
        );
        let blend = match value["blend_type"].as_str() {
            Some("additive") => 1,
            Some("subtract") => 2,
            Some("screen") => 3,
            Some("multiply") => 4,
            Some("lighten") => 5,
            Some("darken") => 6,
            _ => 0,
        };
        (self.api.obs_sceneitem_set_blending_mode)(item, blend);
    }

    unsafe fn prepare_inner(
        &mut self,
        config: &Config,
        window: &str,
        activate_capture: bool,
    ) -> Result<()> {
        self.prepare_scene(config, window, activate_capture, false)?;
        for (index, (id, name, key, device)) in [
            (
                "wasapi_output_capture",
                "Audio du bureau",
                "desktop",
                &config.audio.desktop,
            ),
            (
                "wasapi_output_capture",
                "Audio du bureau 2",
                "desktop_2",
                &config.audio.desktop_2,
            ),
            (
                "wasapi_input_capture",
                "Micro/Aux",
                "microphone",
                &config.audio.microphone,
            ),
            (
                "wasapi_input_capture",
                "Micro/Aux 2",
                "microphone_2",
                &config.audio.microphone_2,
            ),
            (
                "wasapi_input_capture",
                "Micro/Aux 3",
                "microphone_3",
                &config.audio.microphone_3,
            ),
            (
                "wasapi_input_capture",
                "Micro/Aux 4",
                "microphone_4",
                &config.audio.microphone_4,
            ),
        ]
        .into_iter()
        .enumerate()
        {
            if device != "disabled" && activate_capture {
                let source = self.create_source(id, name, &json!({"device_id": device}))?;
                self.apply_audio_mix(source, config, key);
                if let Some(mix) = config.audio.source_mix.get(key) {
                    if let Err(error) = self.attach_filters(source, &mix.filters) {
                        (self.api.obs_source_release)(source);
                        return Err(error);
                    }
                }
                (self.api.obs_set_output_source)((index + 1) as u32, source);
                (self.api.obs_source_release)(source);
            }
        }
        let stream = &config.stream;
        let service_settings = self
            .api
            .data(&json!({"server": stream.server, "bearer_token": stream.bearer_token}))?;
        let service = required(
            (self.api.obs_service_create)(
                c("whip_custom").as_ptr(),
                c("WHIP").as_ptr(),
                service_settings.handle,
                null_mut(),
            ),
            "le service WHIP",
        )?;
        drop(service_settings);
        self.service = service;
        let video = self.api.data(&stream.video_settings)?;
        let audio = self.api.data(&stream.audio_settings)?;
        if stream.apply_service_settings {
            (self.api.obs_service_apply_encoder_settings)(self.service, video.handle, audio.handle);
        }
        let video_encoder = required(
            (self.api.obs_video_encoder_create)(
                c(&stream.video_encoder).as_ptr(),
                c("MiniOBS H.264").as_ptr(),
                video.handle,
                null_mut(),
            ),
            &stream.video_encoder,
        )?;
        drop(video);
        self.video_encoder = video_encoder;
        let audio_encoder = required(
            (self.api.obs_audio_encoder_create)(
                c(&stream.audio_encoder).as_ptr(),
                c("MiniOBS Opus").as_ptr(),
                audio.handle,
                (stream.audio_track - 1) as usize,
                null_mut(),
            ),
            &stream.audio_encoder,
        )?;
        drop(audio);
        self.audio_encoder = audio_encoder;
        (self.api.obs_encoder_set_video)(self.video_encoder, (self.api.obs_get_video)());
        (self.api.obs_encoder_set_audio)(self.audio_encoder, (self.api.obs_get_audio)());
        self.output = required(
            (self.api.obs_output_create)(
                c("whip_output").as_ptr(),
                c("MiniOBS streaming").as_ptr(),
                null_mut(),
                null_mut(),
            ),
            "la sortie WHIP",
        )?;
        (self.api.signal_handler_connect)(
            (self.api.obs_output_get_signal_handler)(self.output),
            c("stop").as_ptr(),
            output_stopped,
            (&*self.stopped as *const AtomicBool).cast_mut().cast(),
        );
        (self.api.obs_output_set_service)(self.output, self.service);
        (self.api.obs_output_set_video_encoder)(self.output, self.video_encoder);
        (self.api.obs_output_set_audio_encoder)(self.output, self.audio_encoder, 0);
        (self.api.obs_output_set_reconnect_settings)(
            self.output,
            if stream.reconnect {
                stream.max_retries
            } else {
                0
            },
            stream.retry_delay_seconds,
        );
        Ok(())
    }

    unsafe fn apply_audio_mix(&self, source: Handle, config: &Config, key: &str) {
        if let Some(mix) = config.audio.source_mix.get(key) {
            self.apply_mix(source, mix);
        } else {
            (self.api.obs_source_set_audio_mixers)(source, 1 << (config.stream.audio_track - 1));
        }
    }

    unsafe fn apply_mix(&self, source: Handle, mix: &SourceMix) {
        (self.api.obs_source_set_volume)(source, mix.volume);
        (self.api.obs_source_set_muted)(source, mix.muted);
        (self.api.obs_source_set_sync_offset)(source, mix.sync_offset);
        (self.api.obs_source_set_audio_mixers)(source, mix.mixers);
    }

    pub fn start(&self) -> Result<()> {
        if self.output.is_null() {
            bail!("La sortie WHIP n'est pas prête.");
        }
        self.stopped.store(false, Ordering::Release);
        if unsafe { !(self.api.obs_output_start)(self.output) } {
            self.stopped.store(true, Ordering::Release);
            bail!("Démarrage du flux impossible. {}", self.error());
        }
        Ok(())
    }

    pub fn check_encoders(&self) -> Result<()> {
        if unsafe { !(self.api.obs_output_initialize_encoders)(self.output, 0) } {
            bail!(
                "Initialisation des encodeurs WHIP impossible. {}",
                self.error()
            );
        }
        Ok(())
    }

    pub fn stopped(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
    }

    pub fn active(&self) -> bool {
        !self.output.is_null() && unsafe { (self.api.obs_output_active)(self.output) }
    }

    pub fn reconnecting(&self) -> bool {
        !self.output.is_null() && unsafe { (self.api.obs_output_reconnecting)(self.output) }
    }

    pub fn sync_fullscreen(&mut self) {
        self.sync_display_fallbacks();
        let Some(state) = self.fullscreen.as_ref() else {
            return;
        };
        if state.next_check > Instant::now() {
            return;
        }
        let foreground = unsafe { GetForegroundWindow() };
        let mut candidate = fullscreen_window(foreground).map(|target| (foreground, target));
        if candidate.is_none() {
            candidate = fullscreen_window(state.window).map(|target| (state.window, target));
        }
        // Only use a window enumerated by OBS, with an unambiguous title.
        let candidate = candidate.and_then(|(window, target)| {
            let targets = self.targets("window_capture", "window").ok()?;
            let title = target.split(':').next()?;
            let mut matching = targets.iter().filter(|entry| {
                entry
                    .value
                    .split(':')
                    .next()
                    .is_some_and(|part| part.eq_ignore_ascii_case(title))
            });
            let entry = matching.next()?;
            (entry.value.eq_ignore_ascii_case(&target) && matching.next().is_none())
                .then(|| (window, entry.value.clone()))
        });
        let state = self.fullscreen.as_mut().unwrap();
        state.next_check = Instant::now() + Duration::from_millis(250);
        let (window, target) = candidate.unwrap_or((null_mut(), String::new()));
        if target != state.target {
            unsafe {
                (self.api.obs_sceneitem_set_visible)(state.item, false);
                if let Ok(data) = self.api.data(&json!({"window": target})) {
                    (self.api.obs_source_update)(self.source, data.handle);
                    (self.api.obs_sceneitem_set_visible)(state.item, !target.is_empty());
                    state.target = target;
                }
            }
        }
        state.window = window;
    }

    fn sync_display_fallbacks(&mut self) {
        let api = &self.api;
        let wgc_monitors = &mut self.wgc_monitors;
        // DXGI can report unsupported output duplication while the rest of
        // the scene keeps streaming. Switch each failing monitor separately.
        self.display_fallbacks.retain_mut(|display| unsafe {
            if (api.obs_source_get_base_width)(display.source) > 0 {
                if display.switched {
                    if !display.monitor.is_empty() {
                        wgc_monitors.insert(display.monitor.clone());
                    }
                    return false;
                }
                display.missing_since = None;
                return true;
            }
            if display.switched {
                return true;
            }
            let since = display.missing_since.get_or_insert_with(Instant::now);
            if since.elapsed() < Duration::from_secs(3) {
                return true;
            }
            if let Ok(data) = api.data(&json!({"method":2})) {
                println!("Capture écran '{}': DXGI sans image, basculement Windows Graphics Capture (WGC)", display.name);
                (api.obs_source_update)(display.source, data.handle);
                display.switched = true;
                true
            } else {
                true
            }
        });
    }

    pub fn captured(&self) -> bool {
        if !self.composition_sources.is_empty() {
            return self
                .composition_sources
                .iter()
                .any(|(_, source)| unsafe { (self.api.obs_source_get_width)(*source) > 0 });
        }
        self.fullscreen
            .as_ref()
            .is_none_or(|capture| !capture.target.is_empty())
            && !self.source.is_null()
            && unsafe { (self.api.obs_source_get_width)(self.source) > 0 }
    }

    pub fn bytes(&self) -> u64 {
        if self.output.is_null() {
            0
        } else {
            unsafe { (self.api.obs_output_get_total_bytes)(self.output) }
        }
    }

    pub fn error(&self) -> String {
        if self.output.is_null() {
            String::new()
        } else {
            unsafe { string((self.api.obs_output_get_last_error)(self.output)) }
        }
    }

    pub fn stop(&self) {
        if !self.output.is_null() && !self.stopped() {
            unsafe {
                if self.active() {
                    (self.api.obs_output_stop)(self.output);
                } else {
                    // WHIP connects asynchronously, before OBS marks the output active.
                    (self.api.obs_output_force_stop)(self.output);
                }
            }
        }
    }

    pub fn start_preview(&mut self, config: &Config, window: &str, streaming: bool) -> Result<()> {
        if self.preview.is_some() {
            return Ok(());
        }
        if !streaming {
            self.clear();
            if let Err(error) = unsafe { self.prepare_scene(config, window, true, true) } {
                self.clear();
                return Err(error);
            }
        }
        let scale =
            (480.0 / config.video.output_width.max(config.video.output_height) as f64).min(1.0);
        let width = ((config.video.output_width as f64 * scale) as u32).max(1);
        let height = ((config.video.output_height as f64 * scale) as u32).max(1);
        let preview = Box::new(Preview {
            width,
            height,
            frame: Mutex::new(None),
        });
        let conversion = VideoScale {
            format: 7,
            width,
            height,
            range: 2,
            colorspace: 3,
        }; // BGRA, full, sRGB
        let divisor = (config.video.fps / config.video.fps_den / 6).max(1);
        unsafe {
            (self.api.obs_add_raw_video_callback2)(
                &conversion,
                divisor,
                preview_frame,
                (&*preview as *const Preview).cast_mut().cast(),
            );
        }
        self.preview = Some(preview);
        Ok(())
    }

    pub fn preview_frame(&self) -> Option<Vec<u8>> {
        self.preview.as_ref()?.frame.lock().ok()?.take()
    }

    pub fn stop_preview(&mut self) {
        if let Some(preview) = self.preview.take() {
            unsafe {
                (self.api.obs_remove_raw_video_callback)(
                    preview_frame,
                    (&*preview as *const Preview).cast_mut().cast(),
                );
            }
        }
    }

    pub fn clear(&mut self) {
        if !self.initialized {
            return;
        }
        self.stop_preview();
        self.fullscreen = None;
        self.composition_sources.clear();
        self.display_fallbacks.clear();
        unsafe {
            if !self.output.is_null() {
                if !self.stopped() {
                    self.stop();
                    let start = Instant::now();
                    while !self.stopped() && start.elapsed() < Duration::from_secs(8) {
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    if !self.stopped() {
                        (self.api.obs_output_force_stop)(self.output);
                    }
                }
                (self.api.obs_output_release)(self.output);
                self.output = null_mut();
                self.stopped.store(true, Ordering::Release);
            }
            for index in 0..=6 {
                (self.api.obs_set_output_source)(index, null_mut());
            }
            for (handle, release) in [
                (&mut self.video_encoder, self.api.obs_encoder_release),
                (&mut self.audio_encoder, self.api.obs_encoder_release),
                (&mut self.service, self.api.obs_service_release),
                (&mut self.scene, self.api.obs_scene_release),
                (&mut self.source, self.api.obs_source_release),
            ] {
                if !handle.is_null() {
                    release(*handle);
                    *handle = null_mut();
                }
            }
            while (self.api.obs_wait_for_destroy_queue)() {}
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.clear();
        if self.initialized {
            unsafe { (self.api.obs_shutdown)() };
        }
    }
}

struct Data<'a> {
    api: &'a Api,
    handle: Handle,
}

impl Api {
    unsafe fn data(&self, value: &Value) -> Result<Data<'_>> {
        let text = serde_json::to_string(value)?;
        let handle = required(
            (self.obs_data_create_from_json)(c(&text).as_ptr()),
            "les paramètres",
        )?;
        Ok(Data { api: self, handle })
    }
}

impl Drop for Data<'_> {
    fn drop(&mut self) {
        unsafe { (self.api.obs_data_release)(self.handle) };
    }
}
