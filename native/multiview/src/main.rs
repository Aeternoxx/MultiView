#![cfg_attr(windows, windows_subsystem = "windows")]
#[cfg(windows)]
mod broadcast;
#[cfg(windows)]
mod broadcast_log;
#[cfg(target_os = "linux")]
mod gsr;
mod language;
mod library;
mod player;
mod theme;
use theme::*;
#[cfg(windows)]
mod surface;
mod updates;
#[cfg(all(test, windows))]
mod viewport_test;
const TITLE: &str = "MultiView 2.0 bêta";
use crate::language::tr;
use eframe::egui::{self, ViewportBuilder, ViewportCommand, ViewportId, WindowLevel};
use library::{Library, Stream};
use player::Player;
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

fn main() -> anyhow::Result<()> {
    gst::init()?;
    #[cfg(target_os = "linux")]
    if let Some(dir) = std::env::current_exe()?.parent() {
        let plugin = dir.join("libgstwebrtchttp.so");
        if plugin.exists() && gst::ElementFactory::find("whepsrc").is_none() {
            gst::Plugin::load_file(plugin)?;
        }
    }
    std::fs::create_dir_all(library::directory())?;
    let lock = std::fs::File::create(library::directory().join("instance.lock"))?;
    if fs2::FileExt::try_lock_exclusive(&lock).is_err() {
        return Ok(());
    }
    let library = Library::load().inspect_err(|e| {
        rfd::MessageDialog::new()
            .set_description(format!("Lecture de la bibliothèque impossible. {e}"))
            .show();
    })?;
    let options = eframe::NativeOptions {
        viewport: layout(&library, "main", [1180., 760.])
            .with_icon(theme::icon())
            .with_min_inner_size([680., 420.]),
        ..Default::default()
    };
    eframe::run_native(
        TITLE,
        options,
        Box::new(move |cc| {
            let logo = Some(theme::setup(&cc.egui_ctx));
            #[cfg(windows)]
            let obs = broadcast::Broadcast::open(&library).ok();
            Ok(Box::new(App {
                logo,
                pinned: library.pins.contains("grid"),
                #[cfg(windows)]
                obs,
                library,
                ..Default::default()
            }))
        }),
    )
    .map_err(|e| anyhow::anyhow!("{e}"))
}

struct Tile {
    player: Player,
    detached: bool,
    pinned: bool,
    stats: bool,
    last: (Instant, u64, u64, u64),
    rate: String,
}
#[derive(Default)]
struct App {
    logo: Option<egui::TextureHandle>,
    settings: bool,
    editor: bool,
    fullscreen_tile: Option<String>,
    #[cfg(target_os = "linux")]
    recorder: gsr::Recorder,
    updates: updates::Updates,
    monitor: Option<Player>,
    monitor_sound: bool,
    drag: Option<String>,
    dirty: Option<Instant>,
    library: Library,
    tiles: HashMap<String, Tile>,
    checks: HashMap<String, (Player, Instant)>,
    availability: HashMap<String, (bool, Instant)>,
    selected: std::collections::HashSet<String>,
    draft: Stream,
    edit: Option<String>,
    picker_open: bool,
    solo: Option<String>,
    tab: usize,
    message: String,
    floating: bool,
    pinned: bool,
    columns: usize,
    #[cfg(windows)]
    obs: Option<broadcast::Broadcast>,
}

impl App {
    fn remember(&mut self, ctx: &egui::Context, key: &str) {
        let Some([x, y, w, h]) = ctx.input(|i| {
            let v = i.viewport();
            if v.fullscreen == Some(true) || v.maximized == Some(true) || v.minimized == Some(true)
            {
                return None;
            }
            let pos = v.outer_rect?.min;
            let size = v.inner_rect?.size();
            Some([pos.x, pos.y, size.x, size.y])
        }) else {
            return;
        };
        if w < 100. || h < 80. {
            return;
        }
        let bounds = [x, y, w, h];
        if self.library.windows.get(key) != Some(&bounds) {
            self.library.windows.insert(key.into(), bounds);
            self.dirty = Some(Instant::now());
        }
    }
    fn broadcast_page(&mut self, ui: &mut egui::Ui) {
        ui.heading(tr("Diffusion", "Broadcast"));
        ui.label(
            egui::RichText::new(tr(
                "Diffuse ta propre capture via WHIP.",
                "Stream your capture over WHIP.",
            ))
            .small()
            .color(DIM),
        );
        ui.add_space(8.);
        let panel = |this: &mut Self, ui: &mut egui::Ui, preview: bool| {
            card().inner_margin(18).show(ui, |ui| {
                ui.set_width(ui.available_width());
                if preview {
                    #[cfg(windows)]
                    if let Some(obs) = &mut this.obs {
                        obs.preview(ui);
                    }
                    this.preview(ui);
                } else {
                    this.broadcast_settings(ui);
                }
            });
        };
        if ui.available_width() >= 940. {
            ui.spacing_mut().item_spacing.x = 16.;
            ui.columns(2, |columns| {
                for (i, col) in columns.iter_mut().enumerate() {
                    egui::ScrollArea::vertical()
                        .id_salt(i)
                        .show(col, |ui| panel(self, ui, i == 1));
                }
            });
        } else {
            egui::ScrollArea::vertical().show(ui, |ui| {
                panel(self, ui, false);
                panel(self, ui, true);
            });
        }
    }
    #[cfg(target_os = "linux")]
    fn broadcast_settings(&mut self, ui: &mut egui::Ui) {
        self.recorder.ui(ui, &mut self.library);
    }
    #[cfg(windows)]
    fn broadcast_settings(&mut self, ui: &mut egui::Ui) {
        if self.obs.is_none() {
            match broadcast::Broadcast::open(&self.library) {
                Ok(obs) => self.obs = Some(obs),
                Err(e) => {
                    ui.colored_label(RED, format!("MiniOBS indisponible · {e}"));
                    if ui.button(tr("Ouvrir les logs", "Open logs")).clicked()
                        && let Err(error) = broadcast::open_log()
                    {
                        self.message = error.to_string();
                    }
                    return;
                }
            }
        }
        ui.heading(tr("Dossiers OBS", "OBS folders"));
        if !self.obs.as_ref().unwrap().active() {
            for (i, label) in [
                tr("Configuration OBS", "OBS settings folder"),
                tr("Installation OBS", "OBS installation folder"),
            ]
            .iter()
            .enumerate()
            {
                ui.horizontal(|ui| {
                    if ui.button(*label).clicked()
                        && let Some(path) = rfd::FileDialog::new().pick_folder()
                    {
                        self.library.obs_paths[i] = path;
                        self.save();
                        self.obs = None;
                    }
                    let path = self.library.obs_paths[i].display().to_string();
                    ui.add(
                        egui::Label::new(
                            egui::RichText::new(if path.is_empty() {
                                tr("Par défaut", "Default")
                            } else {
                                &path
                            })
                            .color(DIM),
                        )
                        .truncate(),
                    )
                    .on_hover_text(path);
                });
            }
        }
        if let Some(obs) = &mut self.obs {
            obs.ui(ui, &mut self.library);
        }
    }
    fn preview(&mut self, ui: &mut egui::Ui) {
        ui.separator();
        ui.heading(tr("Retour WHEP", "WHEP monitor"));
        ui.horizontal_wrapped(|ui|{
            ui.add(egui::TextEdit::singleline(&mut self.library.preview_url).hint_text("https://…/whep").password(true));
            if ui.button(tr("Depuis WHIP","From WHIP")).clicked(){
                #[cfg(windows)]
                let server=std::fs::read(library::directory().join("miniobs.json")).ok().and_then(|b|serde_json::from_slice::<serde_json::Value>(&b).ok()).and_then(|v|v["stream"]["server"].as_str().map(str::to_owned)).unwrap_or_default();
                #[cfg(target_os="linux")]
                let server=self.library.gsr.url.clone();
                if let Ok(mut url)=url::Url::parse(&server) && let Some(prefix)=url.path().trim_end_matches('/').strip_suffix("/whip"){
                    url.set_path(&format!("{prefix}/whep"));
                    let _=url.set_username("");let _=url.set_password(None);
                    url.set_query(None);url.set_fragment(None);
                    self.library.preview_url=url.into();
                }
            }
            if self.monitor.is_some(){
                if ui.button("Stop").clicked(){self.monitor=None;}
                ui.checkbox(&mut self.monitor_sound,"Audio");
            }else if ui.button(tr("Aperçu WHEP","WHEP preview")).clicked() && matches!(url::Url::parse(&self.library.preview_url),Ok(url) if matches!(url.scheme(),"http"|"https")){
                self.save();
                self.monitor_sound=false;
                self.monitor=Some(Player::start(self.library.preview_url.clone(),self.library.servers(),ui.ctx().clone(),self.library.software,true));
            }
        });
        if let Some(player) = &mut self.monitor {
            player.drawn = true;
            player.finish_frame(15);
            player.update(ui.ctx(), if self.monitor_sound { 0.7 } else { 0. });
            ui.label(&player.output.lock().unwrap().status);
            if let Some(image) = &player.texture {
                ui.add(egui::Image::new(image).max_width(ui.available_width()));
            }
        }
    }
    fn online(&self, s: &Stream) -> Option<bool> {
        if let Some(tile) = self.tiles.get(&s.id) {
            return tile
                .player
                .output
                .lock()
                .unwrap()
                .last
                .map(|time| time.elapsed() < Duration::from_secs(5));
        }
        self.availability.get(&s.url).map(|v| v.0)
    }
    fn check_streams(&mut self, ctx: &egui::Context) {
        let minimized = ctx.input(|i| i.viewport().minimized.unwrap_or(false));
        if (self.tab != 0 || minimized || !ctx.input(|i| i.focused)) && !self.picker_open {
            self.checks.clear();
            return;
        }
        self.picker_open = false;
        self.availability.retain(|url, (_, when)| {
            when.elapsed() < Duration::from_secs(60)
                && self.library.streams.iter().any(|s| &s.url == url)
        });
        self.checks.retain(|url, (player, start)| {
            if !self
                .library
                .streams
                .iter()
                .any(|s| &s.url == url && !self.tiles.contains_key(&s.id))
            {
                return false;
            }
            let online = player.output.lock().unwrap().frames > 0;
            if online || start.elapsed() >= Duration::from_secs(12) {
                self.availability
                    .insert(url.clone(), (online, Instant::now()));
                return false;
            }
            true
        });

        for s in &self.library.streams {
            if self.checks.len() >= 2 {
                break;
            }
            if self.tiles.contains_key(&s.id)
                || self.checks.contains_key(&s.url)
                || self.availability.contains_key(&s.url)
            {
                continue;
            }
            let player = Player::probe(
                s.url.clone(),
                self.library.servers(),
                ctx.clone(),
                self.library.software,
            );
            self.checks.insert(s.url.clone(), (player, Instant::now()));
        }
    }
    fn save(&mut self) {
        if cfg!(test) {
            return;
        }
        if let Err(e) = self.library.save() {
            self.message = e.to_string()
        }
    }
    fn start(&mut self, s: &Stream, ctx: &egui::Context) {
        self.availability.remove(&s.url);
        self.checks.remove(&s.url);
        let player = Player::start(
            s.url.clone(),
            self.library.servers(),
            ctx.clone(),
            self.library.software,
            self.library.compatibility,
        );
        self.tiles.insert(
            s.id.clone(),
            Tile {
                player,
                detached: false,
                pinned: self.library.pins.contains(&s.id),
                stats: false,
                last: (Instant::now(), 0, 0, 0),
                rate: String::new(),
            },
        );
    }
    fn library(&mut self, ui: &mut egui::Ui) {
        let n = self.library.streams.len();
        let wide = ui.available_width() >= 850.;
        ui.horizontal(|ui| {
            ui.vertical(|ui| {
                ui.set_width(160.);
                ui.spacing_mut().item_spacing.y = 3.;
                ui.heading(tr("Bibliothèque", "Library"));
                ui.label(
                    egui::RichText::new(format!(
                        "{n} {}",
                        tr("flux configuré(s)", "configured stream(s)")
                    ))
                    .small()
                    .color(DIM),
                );
            });
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                ui.spacing_mut().interact_size.y = 38.;
                if ui
                    .add(primary(tr("+  Ajouter un flux", "+  Add stream")))
                    .clicked()
                {
                    self.message.clear();
                    self.editor = true;
                }
                if n > 0 {
                    if ui.button(tr("Actualiser", "Refresh")).clicked() {
                        self.availability.clear();
                    }
                    if wide {
                        if ui.button(tr("Tout décocher", "Clear all")).clicked() {
                            self.selected.clear();
                        }
                        if ui.button(tr("Tout cocher", "Select all")).clicked() {
                            self.select_online();
                        }
                    }
                }
            });
        });
        ui.add_space(6.);
        if n > 0 {
            let ready: Vec<_> = self
                .library
                .streams
                .iter()
                .filter(|s| self.selected.contains(&s.id) && self.online(s) == Some(true))
                .cloned()
                .collect();
            ui.horizontal_wrapped(|ui| {
                if !wide
                    && ui
                        .button(if self.selected.is_empty() {
                            tr("Tout cocher", "Select all")
                        } else {
                            tr("Tout décocher", "Clear all")
                        })
                        .clicked()
                {
                    if self.selected.is_empty() {
                        self.select_online()
                    } else {
                        self.selected.clear()
                    }
                }
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    for (detached, label) in [
                        (true, tr("↗  Lancer en miniature", "↗  Floating windows")),
                        (false, tr("▶  Lancer en live", "▶  Start live")),
                    ] {
                        let b = if detached {
                            egui::Button::new(label).min_size(egui::vec2(0., 38.))
                        } else {
                            primary(label)
                        };
                        if ui.add_enabled(!ready.is_empty(), b).clicked() {
                            for s in &ready {
                                if !self.tiles.contains_key(&s.id) {
                                    self.start(s, ui.ctx())
                                }
                                self.tiles.get_mut(&s.id).unwrap().detached = detached;
                            }
                            if !detached {
                                self.tab = 1;
                                self.floating = false;
                            }
                        }
                    }
                    ui.label(
                        egui::RichText::new(format!(
                            "{} {}",
                            ready.len(),
                            tr("sélectionné(s)", "selected")
                        ))
                        .small()
                        .color(DIM),
                    );
                });
            });
            ui.add_space(8.);
        }
        egui::ScrollArea::vertical().show(ui, |ui| {
            if n == 0 {
                if empty(ui, false) {
                    self.message.clear();
                    self.editor = true;
                }
                return;
            }
            ui.spacing_mut().item_spacing = egui::vec2(12., 12.);
            let cols = ((ui.available_width() + 12.) / 332.).floor().max(1.) as usize;
            let streams = self.library.streams.clone();
            for row in streams.chunks(cols) {
                ui.columns(cols, |columns| {
                    for (ui, s) in columns.iter_mut().zip(row) {
                        let Some(i) = self.library.streams.iter().position(|v| v.id == s.id) else {
                            continue;
                        };
                        let online = self.online(s);
                        let playing = self.tiles.contains_key(&s.id);
                        let mut selected = self.selected.contains(&s.id);
                        let mut frame = card().inner_margin(egui::Margin::symmetric(12, 10));
                        if selected {
                            frame = frame
                                .fill(egui::Color32::from_rgb(27, 29, 46))
                                .stroke((1., PURPLE));
                        }
                        let r = frame.show(ui, |ui| {
                            let width = ui.available_width();
                            ui.set_width(width);
                            ui.spacing_mut().item_spacing = egui::vec2(5., 3.);
                            ui.allocate_ui_with_layout(
                                egui::vec2(width, 68.),
                                egui::Layout::left_to_right(egui::Align::Center),
                                |ui| {
                                    if ui
                                        .add_enabled(
                                            online == Some(true) || selected,
                                            egui::Checkbox::without_text(&mut selected),
                                        )
                                        .changed()
                                    {
                                        if selected {
                                            self.selected.insert(s.id.clone());
                                        } else {
                                            self.selected.remove(&s.id);
                                        }
                                    }
                                    let w = (ui.available_width() - 148.).max(60.);
                                    ui.allocate_ui_with_layout(
                                        egui::vec2(w, 64.),
                                        egui::Layout::top_down(egui::Align::Min),
                                        |ui| {
                                            ui.set_width(w);
                                            let name = ui
                                                .add(
                                                    egui::Label::new(
                                                        egui::RichText::new(&s.name)
                                                            .font(bold(14.)),
                                                    )
                                                    .truncate()
                                                    .sense(egui::Sense::drag()),
                                                )
                                                .on_hover_cursor(egui::CursorIcon::Grab);
                                            if name.drag_started() {
                                                self.drag = Some(s.id.clone());
                                            }
                                            let host = url::Url::parse(&s.url)
                                                .ok()
                                                .and_then(|u| {
                                                    u.host_str().map(|h| {
                                                        format!("{}://{h}{}", u.scheme(), u.path())
                                                    })
                                                })
                                                .unwrap_or_default();
                                            ui.add(
                                                egui::Label::new(
                                                    egui::RichText::new(host).small().color(DIM),
                                                )
                                                .truncate(),
                                            );
                                            ui.horizontal(|ui| {
                                                ui.spacing_mut().interact_size.y = 16.;
                                                dot(
                                                    ui,
                                                    match online {
                                                        Some(true) => GREEN,
                                                        Some(false) => RED,
                                                        None => AMBER,
                                                    },
                                                );
                                                let status = match online {
                                                    Some(true) if playing => {
                                                        tr("En lecture", "Playing")
                                                    }
                                                    Some(true) => tr("Disponible", "Available"),
                                                    Some(false) => tr("Flux absent", "Offline"),
                                                    None => tr("Vérification…", "Checking…"),
                                                };
                                                ui.add(
                                                    egui::Label::new(
                                                        egui::RichText::new(status).small().color(
                                                            if playing { SOFT } else { DIM },
                                                        ),
                                                    )
                                                    .truncate(),
                                                );
                                            });
                                        },
                                    );
                                    if playing {
                                        if action(ui, Glyph::Stop, tr("Arrêter", "Stop"), true)
                                            .clicked()
                                        {
                                            self.tiles.remove(&s.id);
                                        }
                                    } else if action(
                                        ui,
                                        Glyph::Play,
                                        tr("Lire", "Play"),
                                        online == Some(true),
                                    )
                                    .clicked()
                                    {
                                        self.start(s, ui.ctx());
                                        self.tab = 1;
                                    }
                                    if action(
                                        ui,
                                        Glyph::Window,
                                        tr("Fenêtre flottante", "Floating window"),
                                        online == Some(true),
                                    )
                                    .clicked()
                                    {
                                        if !playing {
                                            self.start(s, ui.ctx());
                                        }
                                        self.tiles.get_mut(&s.id).unwrap().detached = true;
                                    }
                                    if action(ui, Glyph::Edit, tr("Modifier", "Edit"), true)
                                        .clicked()
                                    {
                                        self.edit = Some(s.id.clone());
                                        self.draft = s.clone();
                                        self.message.clear();
                                        self.editor = true;
                                    }
                                    if action(ui, Glyph::Delete, tr("Supprimer", "Remove"), true)
                                        .clicked()
                                        && rfd::MessageDialog::new()
                                            .set_description(format!(
                                                "{} {} ?",
                                                tr("Supprimer", "Remove"),
                                                s.name
                                            ))
                                            .set_buttons(rfd::MessageButtons::YesNo)
                                            .show()
                                            == rfd::MessageDialogResult::Yes
                                    {
                                        self.tiles.remove(&s.id);
                                        self.selected.remove(&s.id);
                                        self.library.windows.remove(&format!("tile:{}", s.id));
                                        self.library.pins.remove(&s.id);
                                        self.library.sizes.remove(&s.id);
                                        self.library.streams.remove(i);
                                        self.save();
                                    }
                                },
                            );
                        });
                        if r.response.contains_pointer()
                            && ui.input(|input| input.pointer.any_released())
                            && let Some(id) = self.drag.take()
                            && let Some(old) = self.library.streams.iter().position(|v| v.id == id)
                        {
                            let moved = self.library.streams.remove(old);
                            self.library.streams.insert(i, moved);
                            self.save();
                        }
                    }
                });
            }
        });
    }
    fn select_online(&mut self) {
        self.selected = self
            .library
            .streams
            .iter()
            .filter(|s| self.online(s) == Some(true))
            .map(|s| s.id.clone())
            .collect();
    }
    fn chrome(&mut self, ctx: &egui::Context) {
        let wide = ctx.screen_rect().width() > 900.;
        egui::TopBottomPanel::top("nav")
            .show_separator_line(false)
            .frame(egui::Frame::new().fill(BG).inner_margin(egui::Margin {
                left: 20,
                right: 20,
                top: 12,
                bottom: 0,
            }))
            .show(ctx, |ui| {
                let (r, _) = ui.allocate_exact_size(
                    egui::vec2(ui.available_width(), 56.),
                    egui::Sense::hover(),
                );
                let p = ui.painter();
                if let Some(icon) = &self.logo {
                    p.image(
                        icon.id(),
                        egui::Rect::from_min_size(
                            r.min + egui::vec2(0., 2.),
                            egui::Vec2::splat(42.),
                        ),
                        egui::Rect::from_min_max(egui::Pos2::ZERO, egui::pos2(1., 1.)),
                        egui::Color32::WHITE,
                    );
                }
                p.text(
                    r.min + egui::vec2(52., if wide { 0. } else { 10. }),
                    egui::Align2::LEFT_TOP,
                    "MultiView",
                    bold(19.),
                    TEXT,
                );
                if wide {
                    p.text(
                        r.min + egui::vec2(52., 26.),
                        egui::Align2::LEFT_TOP,
                        tr(
                            "Diffusion WHIP et lecture WHEP / WebRTC",
                            "WHIP broadcasting and WHEP / WebRTC playback",
                        ),
                        egui::FontId::proportional(12.),
                        DIM,
                    );
                }
                p.line_segment([r.left_bottom(), r.right_bottom()], (1., EDGE));
                let widths = if wide {
                    [126., 74., 106.]
                } else {
                    [103., 56., 85.]
                };
                let mut x = r.center().x - widths.iter().sum::<f32>() / 2. - 3.;
                for (i, title) in [
                    tr("Bibliothèque", "Library"),
                    "Live",
                    tr("Diffusion", "Broadcast"),
                ]
                .iter()
                .enumerate()
                {
                    let rect = egui::Rect::from_min_size(
                        egui::pos2(x, r.bottom() - 40.),
                        egui::vec2(widths[i], 40.),
                    );
                    let response = ui
                        .interact(rect, ui.id().with(i), egui::Sense::click())
                        .on_hover_cursor(egui::CursorIcon::PointingHand);
                    if response.clicked() {
                        self.tab = i;
                    }
                    let active = self.tab == i;
                    p.rect(
                        rect,
                        egui::CornerRadius {
                            nw: 7,
                            ne: 7,
                            sw: 0,
                            se: 0,
                        },
                        if active {
                            BG
                        } else if response.hovered() {
                            CARD
                        } else {
                            ELEV
                        },
                        (1., EDGE),
                        egui::StrokeKind::Inside,
                    );
                    if active {
                        p.line_segment(
                            [
                                rect.left_bottom() + egui::vec2(1., -0.5),
                                rect.right_bottom() - egui::vec2(1., 0.5),
                            ],
                            (2., BG),
                        );
                    }
                    p.text(
                        rect.center(),
                        egui::Align2::CENTER_CENTER,
                        title,
                        egui::FontId::new(13., egui::FontFamily::Name("Selawik Semibold".into())),
                        if active || response.hovered() {
                            TEXT
                        } else {
                            DIM
                        },
                    );
                    x += widths[i] + 3.;
                }
                ui.scope_builder(
                    egui::UiBuilder::new()
                        .max_rect(egui::Rect::from_min_size(
                            r.right_top() + egui::vec2(-154., 3.),
                            egui::vec2(154., 40.),
                        ))
                        .layout(egui::Layout::right_to_left(egui::Align::Center)),
                    |ui| {
                        if action(ui, Glyph::Settings, tr("Paramètres", "Settings"), true).clicked()
                        {
                            self.settings = true;
                        }
                        #[cfg(windows)]
                        if let Some(obs) = &mut self.obs {
                            obs.control(ui);
                        } else {
                            ui.add_enabled(false, on_air(false));
                        }
                        #[cfg(target_os = "linux")]
                        self.recorder.control(ui, &self.library);
                    },
                );
            });
        egui::TopBottomPanel::bottom("footer")
            .frame(
                egui::Frame::new()
                    .fill(ELEV)
                    .inner_margin(egui::Margin::symmetric(20, 6)),
            )
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.label(egui::RichText::new("MultiView").font(bold(12.)));
                    egui::Frame::new()
                        .stroke((1., EDGE))
                        .corner_radius(4)
                        .inner_margin(4)
                        .show(ui, |ui| {
                            ui.small(concat!("v", env!("CARGO_PKG_VERSION")));
                        });
                    ui.colored_label(SOFT, tr("Bêta", "Beta"));
                    if wide {
                        ui.label(egui::RichText::new("WHEP · WebRTC").small().color(DIM));
                    }
                    self.updates.action(ui);
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        ui.hyperlink_to(
                            egui::RichText::new("♥  Ko-fi").small().color(TEXT),
                            "https://ko-fi.com/aeternoxx",
                        );
                        for (english, label) in [(true, "EN"), (false, "FR")] {
                            if ui
                                .add(
                                    egui::Button::new(
                                        egui::RichText::new(label).font(bold(12.)).color(
                                            if self.library.english == english {
                                                TEXT
                                            } else {
                                                DIM
                                            },
                                        ),
                                    )
                                    .frame(false),
                                )
                                .clicked()
                            {
                                self.library.english = english;
                                self.save();
                            }
                        }
                    });
                });
            });
    }
    fn dialogs(&mut self, ctx: &egui::Context) {
        if self.editor {
            let modal = egui::Modal::new("editor".into())
                .frame(card().inner_margin(22))
                .show(ctx, |ui| {
                    ui.set_width(420.);
                    ui.heading(if self.edit.is_some() {
                        tr("Modifier le flux", "Edit stream")
                    } else {
                        tr("Ajouter un flux", "Add stream")
                    });
                    ui.add_space(6.);
                    ui.label(tr("Nom", "Name"));
                    ui.add(
                        egui::TextEdit::singleline(&mut self.draft.name)
                            .margin(egui::Margin::symmetric(10, 9))
                            .desired_width(f32::INFINITY),
                    );
                    ui.label("URL WHEP");
                    ui.add(
                        egui::TextEdit::singleline(&mut self.draft.url)
                            .hint_text("https://serveur/flux/whep")
                            .margin(egui::Margin::symmetric(10, 9))
                            .desired_width(f32::INFINITY),
                    );
                    if !self.message.is_empty() {
                        ui.colored_label(RED, &self.message);
                    }
                    ui.horizontal(|ui| {
                        if ui
                            .add(primary(if self.edit.is_some() {
                                tr("Enregistrer", "Save")
                            } else {
                                tr("Ajouter", "Add")
                            }))
                            .clicked()
                        {
                            let edit = self.edit.as_ref().and_then(|id| {
                                self.library.streams.iter().position(|s| &s.id == id)
                            });
                            let old = edit.map(|i| self.library.streams[i].clone());
                            if let Some(s) = &old {
                                self.draft.volume = s.volume;
                                self.draft.muted = s.muted;
                            }
                            match self.library.insert(self.draft.clone(), edit) {
                                Ok(()) => {
                                    self.edit = None;
                                    self.editor = false;
                                    if let (Some(i), Some(previous)) = (edit, old) {
                                        let s = self.library.streams[i].clone();
                                        if previous.url != s.url
                                            && let Some(tile) = self.tiles.get_mut(&s.id)
                                        {
                                            tile.player = Player::start(
                                                s.url.clone(),
                                                self.library.servers(),
                                                ui.ctx().clone(),
                                                self.library.software,
                                                self.library.compatibility,
                                            );
                                            tile.last = (Instant::now(), 0, 0, 0);
                                            tile.rate.clear();
                                        }
                                    }
                                    self.message.clear();
                                    self.draft = Stream::default();
                                    self.save()
                                }
                                Err(e) => self.message = e.to_string(),
                            }
                        }

                        if ui.button(tr("Annuler", "Cancel")).clicked() {
                            self.editor = false;
                        }
                    });
                });
            if modal.should_close() || !self.editor {
                self.editor = false;
                self.edit = None;
                self.draft = Stream::default();
            }
        }
        if self.settings {
            let modal = egui::Modal::new("settings".into())
                .frame(card().inner_margin(20))
                .show(ctx, |ui| {
                    ui.set_width(500.);
                    ui.horizontal(|ui| {
                        ui.heading(tr("Paramètres", "Settings"));
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if ui.button("×").clicked() {
                                self.settings = false;
                            }
                        });
                    });
                    egui::ScrollArea::vertical()
                        .max_height((ctx.screen_rect().height() - 130.).max(200.))
                        .show(ui, |ui| {
                            ui.separator();
                            ui.heading(tr("Bibliothèque", "Library"));
                            ui.horizontal(|ui| {
                                if ui.button(tr("Importer", "Import")).clicked() {
                                    if let Some(path) = rfd::FileDialog::new()
                                        .add_filter("JSON", &["json"])
                                        .pick_file()
                                    {
                                        self.message = self
                                            .library
                                            .import(&path)
                                            .map(|n| format!("{n} flux ajoutés"))
                                            .unwrap_or_else(|e| e.to_string());
                                    }
                                }
                                if ui.button(tr("Exporter", "Export")).clicked() {
                                    if let Some(path) = rfd::FileDialog::new()
                                        .set_file_name("multiview-streams.json")
                                        .save_file()
                                    {
                                        if let Err(e) = self.library.export(&path) {
                                            self.message = e.to_string()
                                        }
                                    }
                                }
                            });
                            ui.separator();
                            if self.updates.settings(ui, &mut self.library.stable) {
                                self.save()
                            }
                            ui.horizontal(|ui| {
                                let old = self.library.english;
                                ui.selectable_value(&mut self.library.english, false, "Français");
                                ui.selectable_value(&mut self.library.english, true, "English");
                                if old != self.library.english {
                                    self.save()
                                }
                            });
                            if ui
                                .button(tr("Réinitialiser la disposition", "Reset layout"))
                                .clicked()
                            {
                                self.library.windows.clear();
                                self.library.sizes.clear();
                                self.library.pins.clear();
                                self.floating = false;
                                self.pinned = false;
                                self.columns = 0;
                                for t in self.tiles.values_mut() {
                                    t.detached = false;
                                    t.pinned = false
                                }
                                self.save();
                            }
                            ui.heading(tr(
                                "Lecture · prochaines connexions",
                                "Playback · new connections",
                            ));
                            ui.checkbox(
                                &mut self.library.software,
                                tr("Forcer le décodage logiciel", "Force software decoding"),
                            );
                            ui.checkbox(
                                &mut self.library.compatibility,
                                tr("Rendu de compatibilité", "Compatibility rendering"),
                            );
                            ui.horizontal(|ui| {
                                ui.label(tr("Affichage", "Display"));
                                for (n, title) in [
                                    (0, "Source"),
                                    (60, "60 FPS"),
                                    (30, "30 FPS"),
                                    (15, "15 FPS"),
                                ] {
                                    ui.selectable_value(&mut self.library.fps, n, title);
                                }
                            });
                            ui.label("STUN");
                            ui.text_edit_singleline(&mut self.library.ice[0]);
                            ui.label("TURN");
                            ui.add(
                                egui::TextEdit::singleline(&mut self.library.ice[1]).password(true),
                            );
                            ui.label(tr("Identifiant TURN", "TURN username"));
                            ui.text_edit_singleline(&mut self.library.turn_user);
                            ui.label(tr("Mot de passe TURN", "TURN password"));
                            ui.add(
                                egui::TextEdit::singleline(&mut self.library.turn_password)
                                    .password(true),
                            );
                            if ui.add(primary(tr("Enregistrer", "Save"))).clicked() {
                                self.settings = false;
                                self.message = tr("Réglages enregistrés", "Settings saved").into();
                                self.save()
                            }
                        });
                });
            if modal.should_close() {
                self.settings = false;
            }
        }
    }
    fn tile(&mut self, ui: &mut egui::Ui, index: usize) {
        let s = &mut self.library.streams[index];
        let Some(tile) = self.tiles.get_mut(&s.id) else {
            return;
        };
        let mut stop = false;
        let mut changed = false;
        let full = ui.ctx().input(|i| i.viewport().fullscreen.unwrap_or(false));
        let controls = ui.input(|i| i.pointer.hover_pos().is_some_and(|p| p.y < 130.));
        let compact = full
            || (((tile.detached && tile.pinned)
                || (!tile.detached && self.floating && self.pinned))
                && !ui
                    .ctx()
                    .input(|i| i.raw.viewports.values().any(|v| v.focused == Some(true))));
        if !compact || (full && controls) {
            ui.horizontal_wrapped(|ui| {
                if ui
                    .add(
                        egui::Label::new(egui::RichText::new(&s.name).strong())
                            .sense(egui::Sense::drag()),
                    )
                    .drag_started()
                {
                    self.drag = Some(s.id.clone());
                }
                if action(ui, Glyph::Full, tr("Plein écran", "Fullscreen"), true).clicked() {
                    if !tile.detached {
                        self.fullscreen_tile = (!full).then(|| s.id.clone())
                    }
                    fullscreen(ui.ctx())
                }
                if ui
                    .small_button(if tile.detached {
                        tr("Grille", "Grid")
                    } else {
                        tr("Détacher", "Detach")
                    })
                    .clicked()
                {
                    tile.detached = !tile.detached
                }
                if tile.detached {
                    if ui
                        .checkbox(&mut tile.pinned, tr("Épingler", "Pin"))
                        .changed()
                    {
                        if tile.pinned {
                            self.library.pins.insert(s.id.clone());
                        } else {
                            self.library.pins.remove(&s.id);
                        }
                        changed = true;
                    }
                }
                if action(ui, Glyph::Stats, "Stats", true).clicked() {
                    tile.stats = !tile.stats
                }
                if action(ui, Glyph::Stop, "Stop", true).clicked() {
                    stop = true
                }
            });
            ui.horizontal_wrapped(|ui| {
                changed |= ui.checkbox(&mut s.muted, tr("Muet", "Mute")).changed();
                changed |= ui.add(egui::Slider::new(&mut s.volume, 0..=100)).changed();
                let solo = self.solo.as_ref() == Some(&s.id);
                if ui.selectable_label(solo, "Solo").clicked() {
                    self.solo = (!solo).then(|| s.id.clone());
                }
            });
        }
        let out = tile.player.output.lock().unwrap();
        if !compact || (full && controls) {
            if out.recovering && ui.small_button(tr("Réessayer", "Retry")).clicked() {
                tile.player.retry()
            }
            ui.small(&out.status);
        }
        if tile.stats && (!compact || (full && controls)) {
            let elapsed = tile.last.0.elapsed().as_secs_f64();
            if elapsed >= 1. {
                tile.rate = format!(
                    "{:.1} FPS → {:.1} FPS · {:.0} kbit/s",
                    (out.frames - tile.last.1) as f64 / elapsed,
                    (out.presented - tile.last.3) as f64 / elapsed,
                    (out.bytes - tile.last.2) as f64 * 0.008 / elapsed
                );
                tile.last = (Instant::now(), out.frames, out.bytes, out.presented);
            }
            let [width, height] = out.size;
            let jitter = tr("gigue", "jitter");
            let buffer = tr("tampon", "buffer");
            let lost = tr("paquets perdus", "lost packets");
            let skipped = tr("images perdues", "dropped frames");
            ui.small(format!(
                "{width} × {height} · {} · {jitter} {:.1} ms · {buffer} {} ms · {} {lost} · {} {skipped}",
                tile.rate, out.jitter, out.buffer, out.dropped,out.skipped
            ));
        }
        let direct = out.direct;
        let size = egui::vec2(out.size[0] as f32, out.size[1] as f32);
        drop(out);
        if size.x > 0. && size.y > 0. {
            let area = ui.available_size();
            let scale = (area.x / size.x).min(area.y / size.y).max(0.);
            let rect = egui::Align2::CENTER_CENTER
                .align_size_within_rect(size * scale, ui.available_rect_before_wrap());
            let response = ui.allocate_rect(rect, egui::Sense::click());
            tile.player.drawn = !self.settings
                && !self.editor
                && ui.is_rect_visible(rect)
                && !egui::Popup::is_any_open(ui.ctx())
                && !ui.ctx().input(|i| i.viewport().minimized.unwrap_or(false));
            if direct {
                #[cfg(windows)]
                if tile.player.drawn
                    && let Some(surface) = &mut tile.player.surface
                {
                    let title = if tile.detached {
                        format!("MultiView · {} [{}]", s.name, s.id)
                    } else if self.floating {
                        "MultiView Live".into()
                    } else {
                        TITLE.into()
                    };
                    surface.place(ui.ctx(), &title, rect.intersect(ui.clip_rect()));
                }
            } else if let Some(t) = &tile.player.texture {
                ui.painter().image(
                    t.id(),
                    rect,
                    egui::Rect::from_min_max(egui::Pos2::ZERO, egui::pos2(1., 1.)),
                    egui::Color32::WHITE,
                );
            }
            if response.double_clicked() {
                if !tile.detached {
                    self.fullscreen_tile = (!full).then(|| s.id.clone())
                }
                fullscreen(ui.ctx())
            }
        }
        if stop {
            self.tiles.remove(&s.id);
        }
        if changed {
            self.dirty = Some(Instant::now())
        }
    }
    fn grid(&mut self, ui: &mut egui::Ui) {
        let game_overlay = self.floating
            && self.pinned
            && !ui
                .ctx()
                .input(|i| i.raw.viewports.values().any(|v| v.focused == Some(true)));
        if ui.ctx().input(|i| i.viewport().fullscreen.unwrap_or(false)) {
            if let Some(i) = self.library.streams.iter().position(|s| {
                Some(&s.id) == self.fullscreen_tile.as_ref()
                    && self.tiles.get(&s.id).is_some_and(|t| !t.detached)
            }) {
                self.tile(ui, i);
                return;
            }
        } else {
            self.fullscreen_tile = None
        }
        if !game_overlay {
            ui.horizontal_wrapped(|ui| {
                ui.menu_button(tr("Flux", "Streams"), |ui| {
                    self.picker_open = true;
                    if ui.button(tr("Actualiser", "Refresh")).clicked() {
                        self.availability.clear()
                    }
                    for s in self.library.streams.clone() {
                        let mut live = self.tiles.contains_key(&s.id);
                        if ui
                            .add_enabled(
                                live || self.online(&s) == Some(true),
                                egui::Checkbox::new(&mut live, &s.name),
                            )
                            .changed()
                        {
                            if live {
                                self.start(&s, ui.ctx())
                            } else {
                                self.tiles.remove(&s.id);
                            }
                        }
                        if let Some(t) = self.tiles.get_mut(&s.id)
                            && t.detached
                            && ui.small_button(tr("Rattacher", "Dock")).clicked()
                        {
                            t.detached = false
                        }
                    }
                });
                if ui
                    .button(if self.floating {
                        tr("Rattacher", "Dock")
                    } else {
                        tr("Grille flottante", "Floating grid")
                    })
                    .clicked()
                {
                    self.floating = !self.floating
                }
                if self.floating {
                    if ui
                        .checkbox(&mut self.pinned, tr("Épingler", "Pin"))
                        .changed()
                    {
                        if self.pinned {
                            self.library.pins.insert("grid".into());
                        } else {
                            self.library.pins.remove("grid");
                        }
                        self.save()
                    }
                }
                ui.add(
                    egui::Slider::new(&mut self.columns, 0..=6)
                        .text(tr("Colonnes (0 auto)", "Columns (0 auto)")),
                );
                if ui.button(tr("Ajuster", "Fit")).clicked() {
                    self.library.sizes.clear();
                    self.columns = 0;
                    self.save()
                }
                if ui.button(tr("Tout arrêter", "Stop all")).clicked() {
                    self.tiles.clear();
                    self.floating = false;
                }
            });
        }
        let indices: Vec<_> = self
            .library
            .streams
            .iter()
            .enumerate()
            .filter(|(_, s)| self.tiles.get(&s.id).is_some_and(|t| !t.detached))
            .map(|(i, _)| i)
            .collect();
        if !game_overlay {
            ui.add_space(8.);
        }
        if indices.is_empty() {
            if empty(ui, true) {
                self.tab = 0;
                self.floating = false;
            }
            return;
        }
        let cols = if self.columns == 0 {
            (indices.len() as f32).sqrt().ceil() as usize
        } else {
            self.columns.min(indices.len())
        };
        let height = (ui.available_height() / indices.len().div_ceil(cols) as f32 - 8.).max(210.);
        egui::ScrollArea::vertical().show(ui, |ui| {
            for row in indices.chunks(cols) {
                ui.columns(cols, |columns| {
                    for (col, i) in columns.iter_mut().zip(row) {
                        let id = self.library.streams[*i].id.clone();
                        let h = self.library.sizes.get(&id).copied().unwrap_or(height);
                        let tile = col.allocate_ui(egui::vec2(col.available_width(), h), |ui| {
                            ui.push_id(*i, |ui| {
                                if game_overlay {
                                    self.tile(ui, *i);
                                } else {
                                    card().inner_margin(8).show(ui, |ui| {
                                        ui.set_min_size(ui.available_size());
                                        self.tile(ui, *i);
                                    });
                                }
                            });
                        });
                        if game_overlay {
                            continue;
                        }
                        let grip = col.allocate_response(
                            egui::vec2(col.available_width(), 6.),
                            egui::Sense::drag(),
                        );
                        col.painter().line_segment(
                            [grip.rect.left_center(), grip.rect.right_center()],
                            egui::Stroke::new(2_f32, col.visuals().widgets.inactive.bg_fill),
                        );
                        if grip.dragged() {
                            self.library
                                .sizes
                                .insert(id, (h + grip.drag_delta().y).clamp(170., 2160.));
                            self.dirty = Some(Instant::now())
                        }
                        grip.on_hover_cursor(egui::CursorIcon::ResizeVertical);
                        if tile.response.contains_pointer()
                            && col.input(|i| i.pointer.any_released())
                            && let Some(src) = self.drag.take()
                            && let Some(from) =
                                self.library.streams.iter().position(|s| s.id == src)
                        {
                            self.library.streams.swap(from, *i);
                            self.save()
                        }
                    }
                });
            }
        });
    }
}
fn fullscreen(ctx: &egui::Context) {
    ctx.send_viewport_cmd(ViewportCommand::Fullscreen(
        !ctx.input(|i| i.viewport().fullscreen.unwrap_or(false)),
    ));
}
fn layout(lib: &Library, key: &str, default: [f32; 2]) -> ViewportBuilder {
    let builder = ViewportBuilder::default().with_inner_size(default);
    if let Some([x, y, w, h]) = lib.windows.get(key).copied() {
        builder.with_position([x, y]).with_inner_size([w, h])
    } else {
        builder
    }
}
fn floating(
    ctx: &egui::Context,
    builder: ViewportBuilder,
    id: ViewportId,
    title: &str,
    pin: bool,
    content: impl FnOnce(&mut egui::Ui),
) -> bool {
    let mut closed = false;
    let mut draw = Some(content);
    ctx.show_viewport_immediate(id, builder.with_title(title), |ctx, _| {
        closed = ctx.input(|i| i.viewport().close_requested());
        if closed {
            return;
        }
        let focused = ctx.input(|i| i.raw.viewports.values().any(|v| v.focused == Some(true)));
        ctx.send_viewport_cmd(ViewportCommand::WindowLevel(if pin {
            WindowLevel::AlwaysOnTop
        } else {
            WindowLevel::Normal
        }));
        ctx.send_viewport_cmd(ViewportCommand::MousePassthrough(pin && !focused));
        if ctx.input(|i| i.key_pressed(egui::Key::Escape)) {
            ctx.send_viewport_cmd(ViewportCommand::Fullscreen(false))
        }
        egui::CentralPanel::default().show(ctx, |ui| {
            if let Some(f) = draw.take() {
                f(ui)
            }
        });
    });
    closed
}

impl eframe::App for App {
    fn update(&mut self, ctx: &egui::Context, _: &mut eframe::Frame) {
        ctx.request_repaint_after(Duration::from_millis(300));
        if !cfg!(test) {
            self.updates.tick(self.library.stable);
        }
        language::set(self.library.english);
        if self.tab != 2 {
            self.monitor = None
        }
        if self
            .dirty
            .is_some_and(|t| t.elapsed() > Duration::from_millis(600))
        {
            self.dirty = None;
            self.save()
        }
        self.check_streams(ctx);
        self.remember(ctx, "main");
        #[cfg(windows)]
        if let Some(obs) = &mut self.obs {
            obs.tick(ctx, self.tab == 2)
        }
        self.tiles
            .retain(|_, t| !t.player.output.lock().unwrap().ended);
        if self
            .solo
            .as_ref()
            .is_some_and(|id| !self.tiles.contains_key(id))
        {
            self.solo = None
        }
        for s in &self.library.streams {
            if let Some(t) = self.tiles.get_mut(&s.id) {
                let muted = self.solo.as_ref().map_or(s.muted, |id| id != &s.id);
                t.player
                    .update(ctx, if muted { 0. } else { s.volume as f64 / 100. });
            }
        }
        if ctx.input(|i| i.key_pressed(egui::Key::Escape)) {
            ctx.send_viewport_cmd(ViewportCommand::Fullscreen(false))
        }
        let full = self.tab == 1 && ctx.input(|i| i.viewport().fullscreen.unwrap_or(false));
        if !full {
            self.chrome(ctx);
        }
        egui::CentralPanel::default()
            .frame(if full {
                egui::Frame::NONE.fill(BG)
            } else {
                egui::Frame::new().fill(BG).inner_margin(egui::Margin {
                    left: 20,
                    right: 20,
                    top: 0,
                    bottom: 10,
                })
            })
            .show(ctx, |ui| {
                let frame = if full {
                    egui::Frame::NONE
                } else {
                    egui::Frame::new()
                        .stroke((1., EDGE))
                        .corner_radius(egui::CornerRadius {
                            nw: 0,
                            ne: 0,
                            sw: 10,
                            se: 10,
                        })
                        .inner_margin(egui::Margin::symmetric(18, 16))
                };
                frame.show(ui, |ui| {
                    ui.set_min_size(ui.available_size());
                    if !self.message.is_empty() && !self.editor {
                        ui.horizontal(|ui| {
                            ui.colored_label(SOFT, &self.message);
                            if ui.small_button("×").clicked() {
                                self.message.clear();
                            }
                        });
                    }
                    match self.tab {
                        0 => self.library(ui),
                        1 if !self.floating => self.grid(ui),
                        1 => {
                            if ui.button(tr("Rattacher la grille", "Dock grid")).clicked() {
                                self.floating = false
                            }
                        }
                        2 => self.broadcast_page(ui),
                        _ => {}
                    }
                });
            });
        self.dialogs(ctx);
        if self.floating
            && floating(
                ctx,
                layout(&self.library, "grid", [800., 520.]),
                ViewportId::from_hash_of("grid"),
                "MultiView Live",
                self.pinned,
                |ui| {
                    self.remember(ui.ctx(), "grid");
                    self.grid(ui)
                },
            )
        {
            self.floating = false
        }
        for i in 0..self.library.streams.len() {
            let s = &self.library.streams[i];
            if let Some(t) = self.tiles.get(&s.id).filter(|t| t.detached) {
                let s = s.clone();
                if floating(
                    ctx,
                    layout(&self.library, &format!("tile:{}", s.id), [650., 450.]),
                    ViewportId::from_hash_of(("stream", &s.id)),
                    &format!("MultiView · {} [{}]", s.name, s.id),
                    t.pinned,
                    |ui| {
                        self.remember(ui.ctx(), &format!("tile:{}", s.id));
                        self.tile(ui, i)
                    },
                ) {
                    if let Some(t) = self.tiles.get_mut(&s.id) {
                        t.detached = false
                    }
                }
            }
        }
        for tile in self.tiles.values_mut() {
            tile.player.finish_frame(self.library.fps);
        }
        if ctx.input(|i| i.pointer.any_released()) {
            self.drag = None
        }
    }
    fn on_exit(&mut self, _: Option<&eframe::glow::Context>) {
        self.save()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "requires local MediaMTX and x265enc"]
    fn reconnect_after_publisher_restart() {
        use gst::prelude::*;
        use std::time::{Duration, Instant};
        gst::init().unwrap();
        let publish = || {
            gst::parse::launch(concat!(
            "videotestsrc pattern=ball is-live=true ! video/x-raw,width=320,height=180,framerate=25/1,format=I420 ! ",
            "x265enc tune=zerolatency speed-preset=ultrafast key-int-max=25 ! h265parse ! ",
            "rtspclientsink protocols=tcp location=rtsp://127.0.0.1:18554/recovery"
        )).unwrap()
        };
        let mut player = super::Player::start(
            "http://127.0.0.1:18889/recovery/whep".into(),
            Default::default(),
            Default::default(),
            true,
            true,
        );
        player.drawn = true;
        player.finish_frame(15);
        let wait = |feed: &gst::Element, predicate: &dyn Fn(&super::player::Output) -> bool| {
            let start = Instant::now();
            loop {
                if predicate(&player.output.lock().unwrap()) {
                    return;
                }
                if let Some(message) = feed.bus().unwrap().pop_filtered(&[gst::MessageType::Error])
                {
                    let _ = feed.set_state(gst::State::Null);
                    panic!("Test publisher: {message:?}")
                }
                if start.elapsed() > Duration::from_secs(30) {
                    let status = player.output.lock().unwrap().status.clone();
                    let _ = feed.set_state(gst::State::Null);
                    panic!("timeout: {status}")
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        };
        let feed = publish();
        feed.set_state(gst::State::Playing).unwrap();
        wait(&feed, &|out| out.frames >= 25 && out.image.is_some());
        feed.set_state(gst::State::Null).unwrap();
        wait(&feed, &|out| out.recovering);
        let previous = player.output.lock().unwrap().frames;
        let feed = publish();
        feed.set_state(gst::State::Playing).unwrap();
        wait(&feed, &|out| out.frames >= previous + 25 && !out.recovering);
        feed.set_state(gst::State::Null).unwrap();
    }

    #[test]
    #[ignore = "requires WHEP test server"]
    fn playback() {
        gst::init().unwrap();
        let ctx = eframe::egui::Context::default();
        let players: Vec<_> = ["h265", "h264"]
            .into_iter()
            .map(|codec| {
                super::Player::start(
                    format!("http://127.0.0.1:18889/{codec}/whep"),
                    Default::default(),
                    ctx.clone(),
                    std::env::var_os("MV_CPU").is_some(),
                    std::env::var_os("MV_COMPAT").is_some(),
                )
            })
            .collect();
        for player in &players {
            player.output.lock().unwrap().visible = true;
        }
        for _ in 0..120 {
            #[cfg(windows)]
            unsafe {
                use windows_sys::Win32::UI::WindowsAndMessaging::*;
                let mut msg = std::mem::zeroed();
                while PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                    DispatchMessageW(&msg);
                }
            }
            if players
                .iter()
                .all(|p| p.output.lock().unwrap().frames >= 180)
            {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        for (player, codec) in players.iter().zip(["H265", "H264"]) {
            let out = player.output.lock().unwrap();
            println!(
                "{} · {} frames · direct {}",
                out.status, out.frames, out.direct
            );
            println!(
                "{} frames delivered by sink, D3D11 memory {}",
                out.rendered, out.d3d_memory
            );
            if out.status.contains("d3d11") && out.direct {
                assert!(out.d3d_memory);
            }
            assert!(out.frames >= 180 && out.rendered > 0);
            assert!(out.status.starts_with(codec));
            if std::env::var_os("MV_CPU").is_some() {
                assert!(out.status.contains("avdec"))
            }
        }
    }
    #[test]
    #[ignore = "requires WHEP test server"]
    fn availability_without_presentation() {
        gst::init().unwrap();
        let probe = super::Player::probe(
            "http://127.0.0.1:18889/h265/whep".into(),
            Default::default(),
            Default::default(),
            std::env::var_os("MV_CPU").is_some(),
        );
        for _ in 0..120 {
            if probe.output.lock().unwrap().frames > 0 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let out = probe.output.lock().unwrap();
        assert!(out.frames > 0, "{}", out.status);
        assert!(!out.direct && out.presented == 0 && out.image.is_none());
    }
}
