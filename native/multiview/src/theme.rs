use crate::language::tr;
use eframe::egui::*;
pub const BG: Color32 = Color32::from_rgb(16, 18, 23);
pub const ELEV: Color32 = Color32::from_rgb(21, 24, 31);
pub const CARD: Color32 = Color32::from_rgb(25, 28, 36);
pub const LINE: Color32 = Color32::from_rgb(48, 53, 65);
pub const EDGE: Color32 = Color32::from_rgb(56, 61, 73);
pub const TEXT: Color32 = Color32::from_rgb(231, 234, 240);
pub const DIM: Color32 = Color32::from_rgb(146, 153, 168);
pub const PURPLE: Color32 = Color32::from_rgb(101, 88, 232);
pub const SOFT: Color32 = Color32::from_rgb(166, 156, 255);
pub const RED: Color32 = Color32::from_rgb(255, 89, 104);
pub const GREEN: Color32 = Color32::from_rgb(53, 208, 127);
pub const AMBER: Color32 = Color32::from_rgb(230, 182, 76);
pub fn bold(size: f32) -> FontId {
    FontId::new(size, FontFamily::Name("Selawik Bold".into()))
}
pub fn icon() -> IconData {
    let img = image::load_from_memory(include_bytes!("../../../resources/icon.png"))
        .unwrap()
        .thumbnail(128, 128)
        .to_rgba8();
    IconData {
        width: img.width(),
        height: img.height(),
        rgba: img.into_raw(),
    }
}
pub fn setup(ctx: &Context) -> TextureHandle {
    ctx.set_theme(Theme::Dark);
    let mut fonts = FontDefinitions::default();
    let fallback = fonts.families[&FontFamily::Proportional].clone();
    for (name, data) in [
        (
            "Selawik",
            include_bytes!("../../../public/fonts/selawik/selawk.ttf").as_slice(),
        ),
        (
            "Selawik Bold",
            include_bytes!("../../../public/fonts/selawik/selawkb.ttf").as_slice(),
        ),
        (
            "Selawik Semibold",
            include_bytes!("../../../public/fonts/selawik/selawksb.ttf").as_slice(),
        ),
    ] {
        fonts
            .font_data
            .insert(name.into(), FontData::from_static(data).into());
        let mut list = fallback.clone();
        list.insert(0, name.into());
        fonts.families.insert(
            if name == "Selawik" {
                FontFamily::Proportional
            } else {
                FontFamily::Name(name.into())
            },
            list,
        );
    }
    ctx.set_fonts(fonts);
    let mut v = Visuals::dark();
    v.panel_fill = BG;
    v.window_fill = ELEV;
    v.extreme_bg_color = BG;
    v.faint_bg_color = CARD;
    v.window_corner_radius = 12.into();
    v.window_stroke = Stroke::new(1_f32, EDGE);
    v.selection.bg_fill = PURPLE;
    v.selection.stroke = Stroke::new(1_f32, TEXT);
    v.hyperlink_color = SOFT;
    v.warn_fg_color = AMBER;
    v.error_fg_color = RED;
    for (w, fill, line, fg) in [
        (&mut v.widgets.noninteractive, CARD, LINE, TEXT),
        (
            &mut v.widgets.inactive,
            Color32::from_rgb(32, 36, 45),
            EDGE,
            TEXT,
        ),
        (
            &mut v.widgets.hovered,
            Color32::from_rgb(42, 46, 59),
            SOFT,
            Color32::WHITE,
        ),
        (&mut v.widgets.active, PURPLE, SOFT, Color32::WHITE),
        (&mut v.widgets.open, CARD, PURPLE, TEXT),
    ] {
        w.bg_fill = fill;
        w.weak_bg_fill = fill;
        w.bg_stroke = Stroke::new(1_f32, line);
        w.fg_stroke = Stroke::new(1.4_f32, fg);
        w.corner_radius = 7.into();
        w.expansion = 0.;
    }
    ctx.set_visuals(v);
    ctx.style_mut(|s| {
        s.spacing.button_padding = vec2(12., 7.);
        s.spacing.item_spacing = vec2(8., 8.);
        s.spacing.interact_size.y = 30.;
        s.text_styles.insert(TextStyle::Heading, bold(17.));
        s.text_styles
            .insert(TextStyle::Body, FontId::proportional(14.));
        s.text_styles
            .insert(TextStyle::Small, FontId::proportional(12.));
        s.text_styles.insert(
            TextStyle::Button,
            FontId::new(13., FontFamily::Name("Selawik Semibold".into())),
        );
    });
    let icon = icon();
    ctx.load_texture(
        "MultiView",
        ColorImage::from_rgba_unmultiplied([icon.width as usize, icon.height as usize], &icon.rgba),
        TextureOptions::LINEAR,
    )
}
pub fn card() -> Frame {
    Frame::new()
        .fill(CARD)
        .stroke((1., LINE))
        .corner_radius(10)
        .inner_margin(14)
}
pub fn primary(text: impl Into<String>) -> Button<'static> {
    Button::new(RichText::new(text).color(Color32::WHITE))
        .fill(PURPLE)
        .stroke((1., Color32::from_rgb(119, 106, 245)))
        .min_size(vec2(0., 38.))
}
pub fn dot(ui: &mut Ui, color: Color32) {
    let (r, _) = ui.allocate_exact_size(Vec2::splat(14.), Sense::hover());
    ui.painter()
        .circle_filled(r.center(), 7., color.gamma_multiply(0.17));
    ui.painter().circle_filled(r.center(), 4.3, color);
}
#[derive(Clone, Copy, PartialEq)]
pub enum Glyph {
    Play,
    Stop,
    Window,
    Edit,
    Delete,
    Settings,
    Full,
    Stats,
}
pub fn action(ui: &mut Ui, g: Glyph, label: &str, enabled: bool) -> Response {
    let side = if g == Glyph::Settings { 40. } else { 32. };
    let mut b = Button::new("")
        .stroke((1., EDGE))
        .min_size(Vec2::splat(side))
        .fill(CARD);
    if g == Glyph::Delete {
        b = b
            .fill(Color32::from_rgb(39, 26, 31))
            .stroke((1., Color32::from_rgb(85, 49, 58)))
    }
    let r = ui
        .add_enabled(enabled, b)
        .on_hover_text(label)
        .on_disabled_hover_text(label);
    let p = ui.painter();
    let c = r.rect.center();
    let at = |x, y| c + vec2(x, y);
    let color = if !enabled {
        Color32::from_gray(79)
    } else if g == Glyph::Delete {
        RED
    } else if r.hovered() {
        SOFT
    } else {
        Color32::from_rgb(182, 189, 201)
    };
    let stroke = Stroke::new(1.4_f32, color);
    let line = |x, y, u, v| {
        p.line_segment([at(x, y), at(u, v)], stroke);
    };
    let outline = |size| {
        p.rect_stroke(
            Rect::from_center_size(c, Vec2::splat(size)),
            2.,
            stroke,
            StrokeKind::Inside,
        );
    };
    match g {
        Glyph::Play => {
            p.add(Shape::convex_polygon(
                vec![at(-4., -5.), at(5., 0.), at(-4., 5.)],
                color,
                Stroke::NONE,
            ));
        }
        Glyph::Stop => {
            p.rect_filled(Rect::from_center_size(c, Vec2::splat(9.)), 1., color);
        }
        Glyph::Window => {
            line(-6., -4., -1., -4.);
            line(-6., -4., -6., 6.);
            line(-6., 6., 4., 6.);
            line(4., 6., 4., 1.);
            line(1., -6., 6., -6.);
            line(6., -6., 6., -1.);
            line(-1., 1., 6., -6.);
        }
        Glyph::Delete => {
            line(-6., -4., 6., -4.);
            line(-2., -6., 2., -6.);
            line(-4., -3., -3., 6.);
            line(4., -3., 3., 6.);
            line(-3., 6., 3., 6.);
            for x in [-1., 1.] {
                line(x, -2., x, 4.);
            }
        }
        Glyph::Edit => {
            p.add(Shape::closed_line(
                vec![
                    at(-6., 6.),
                    at(-5., 2.),
                    at(3., -6.),
                    at(6., -3.),
                    at(-2., 5.),
                ],
                stroke,
            ));
            line(1., -4., 4., -1.);
        }
        Glyph::Settings => {
            p.circle_stroke(c, 3., stroke);
            p.add(Shape::closed_line(
                (0..32)
                    .map(|i| {
                        c + Vec2::angled(i as f32 * std::f32::consts::TAU / 32.)
                            * if i % 4 < 2 { 9. } else { 6.7 }
                    })
                    .collect(),
                stroke,
            ));
        }
        Glyph::Full => outline(14.),
        Glyph::Stats => {
            for (x, h) in [(-5., 1.), (0., -5.), (5., -2.)] {
                line(x, h, x, 6.);
            }
        }
    }
    r
}
pub fn empty(ui: &mut Ui, live: bool) -> bool {
    let h = (ui.available_height() - 2.).clamp(170., 360.);
    Frame::new().fill(Color32::from_rgb(20,23,29)).corner_radius(14).stroke((1.,EDGE)).show(ui,|ui|{
 ui.set_min_size(vec2(ui.available_width(),h));
 ui.vertical_centered(|ui|{
 ui.add_space(((h-198.)/2.).max(0.));
 let (r,_)=ui.allocate_exact_size(Vec2::splat(58.),Sense::hover());
 ui.painter().rect_filled(r,16.,Color32::from_rgb(36,33,63));
 let c=r.center();
 ui.painter().rect_stroke(Rect::from_center_size(c,vec2(28.,21.)),4.,(2.,SOFT),StrokeKind::Inside);
 ui.painter().add(Shape::convex_polygon(vec![c+vec2(-3.,-5.),c+vec2(5.,0.),c+vec2(-3.,5.)],SOFT,Stroke::NONE));
 ui.add_space(8.);
 ui.heading(if live{tr("Aucun flux en lecture","No streams playing")}else{tr("Votre espace vidéo est prêt","Your video space is ready")});
 ui.colored_label(DIM,if live{tr("Lancez un ou plusieurs flux depuis la Bibliothèque pour les afficher ici.","Start streams from the library to display them here.")}else{tr("Ajoutez un flux WHEP pour commencer.","Add a WHEP stream to get started.")});
 ui.add_space(10.);
 ui.add(primary(if live{tr("Ouvrir la Bibliothèque","Open library")}else{tr("+  Ajouter un flux","+  Add stream")})).clicked()
 }).inner
 }).inner
}
pub fn on_air(active: bool) -> Button<'static> {
    let color = if active { RED } else { DIM };
    Button::new(RichText::new("O N  A I R").font(bold(13.)).color(color))
        .fill(ELEV)
        .stroke((2., if active { RED } else { Color32::from_gray(88) }))
        .corner_radius(4)
        .min_size(vec2(94., 38.))
}
