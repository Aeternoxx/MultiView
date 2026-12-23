//! A child window owned by the UI thread. GStreamer renders into it directly.
//! Reparenting this host keeps the decoder and WHEP connection alive.
use eframe::egui;
use std::ptr::null_mut;
use windows_sys::Win32::{Foundation::HWND, UI::WindowsAndMessaging::*};

pub struct Surface {
    handle: HWND,
    placement: Option<(HWND, [i32; 4])>,
}

impl Surface {
    pub fn new() -> Option<Self> {
        // STATIC is a system class. The hidden host doesn't accept input.
        let handle = unsafe {
            CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                windows_sys::core::w!("STATIC"),
                null_mut(),
                WS_POPUP | WS_DISABLED | WS_CLIPCHILDREN,
                0,
                0,
                16,
                16,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
            )
        };
        (!handle.is_null()).then_some(Self {
            handle,
            placement: None,
        })
    }
    pub fn id(&self) -> usize {
        self.handle as usize
    }
    pub fn place(&mut self, ctx: &egui::Context, title: &str, rect: egui::Rect) {
        let scale = ctx.pixels_per_point();
        let coords = [rect.min.x, rect.min.y, rect.width(), rect.height()]
            .map(|v| (v * scale).round() as i32);
        let [x, y, w, h] = coords;
        if w < 2 || h < 2 {
            self.hide();
            return;
        }
        let title: Vec<u16> = title.encode_utf16().chain([0]).collect();
        unsafe {
            let mut parent = null_mut();
            loop {
                parent = FindWindowExW(null_mut(), parent, null_mut(), title.as_ptr());
                if parent.is_null() {
                    self.hide();
                    return;
                }
                let mut pid = 0;
                GetWindowThreadProcessId(parent, &mut pid);
                if pid == std::process::id() {
                    break;
                }
            }
            if self.placement == Some((parent, coords)) {
                return;
            }
            if self.placement.map(|p| p.0) != Some(parent) {
                SetWindowLongW(
                    self.handle,
                    GWL_STYLE,
                    (WS_CHILD | WS_DISABLED | WS_CLIPCHILDREN | WS_CLIPSIBLINGS) as i32,
                );
                SetParent(self.handle, parent);
            }
            SetWindowPos(
                self.handle,
                HWND_TOP,
                x,
                y,
                w,
                h,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
            self.placement = Some((parent, coords));
        }
    }
    pub fn hide(&mut self) {
        if self.placement.take().is_some() {
            unsafe {
                ShowWindow(self.handle, SW_HIDE);
                SetParent(self.handle, null_mut());
                SetWindowLongW(
                    self.handle,
                    GWL_STYLE,
                    (WS_POPUP | WS_DISABLED | WS_CLIPCHILDREN) as i32,
                );
            }
        }
    }
}
impl Drop for Surface {
    fn drop(&mut self) {
        // Post destruction so a streaming thread finishing Present can release the window.
        unsafe {
            PostMessageW(self.handle, WM_CLOSE, 0, 0);
        }
    }
}
