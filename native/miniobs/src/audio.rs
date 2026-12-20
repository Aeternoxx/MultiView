use windows::{
    core::Interface,
    Win32::{
        Media::Audio::{
            eConsole, eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
            MMDeviceEnumerator,
        },
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_MULTITHREADED,
        },
    },
};

pub struct Ducking {
    session: Option<IAudioSessionControl2>,
    uninitialize: bool,
}

impl Ducking {
    pub fn disable() -> windows::core::Result<Self> {
        unsafe {
            let initialized = CoInitializeEx(None, COINIT_MULTITHREADED);
            // OBS or another Win32 component may already have selected an apartment.
            let uninitialize = initialized.is_ok();
            let result = (|| {
                let enumerator: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)?;
                let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?;
                let manager: IAudioSessionManager2 = device.Activate(CLSCTX_INPROC_SERVER, None)?;
                let session: IAudioSessionControl2 =
                    manager.GetAudioSessionControl(None, 0)?.cast()?;
                session.SetDuckingPreference(true)?;
                Ok(Self {
                    session: Some(session),
                    uninitialize,
                })
            })();
            if result.is_err() && uninitialize {
                CoUninitialize();
            }
            result
        }
    }
}

impl Drop for Ducking {
    fn drop(&mut self) {
        unsafe {
            if let Some(session) = self.session.take() {
                let _ = session.SetDuckingPreference(false);
                drop(session);
            }
            if self.uninitialize {
                CoUninitialize();
            }
        }
    }
}
