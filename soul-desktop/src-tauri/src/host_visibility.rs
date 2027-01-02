#[derive(Default)]
struct Visibility {
    minimized: bool,
    locked: bool,
}

enum Event {
    Minimize,
    Restore,
    Lock,
    Unlock,
}

impl Visibility {
    fn visible(&self) -> bool {
        !self.minimized && !self.locked
    }

    fn update(&mut self, event: Event) -> Option<bool> {
        let before = self.visible();
        match event {
            Event::Minimize => self.minimized = true,
            Event::Restore => self.minimized = false,
            Event::Lock => self.locked = true,
            Event::Unlock => self.locked = false,
        }
        let visible = self.visible();
        (before != visible).then_some(visible)
    }
}

#[cfg(windows)]
pub use native::attach;

#[cfg(windows)]
mod native {
    use super::{Event, Visibility};
    use tauri::WebviewWindow;
    use windows::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        System::RemoteDesktop::{
            WTSRegisterSessionNotification, WTSUnRegisterSessionNotification,
            NOTIFY_FOR_THIS_SESSION,
        },
        UI::{
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::{
                SIZE_MAXIMIZED, SIZE_MINIMIZED, SIZE_RESTORED, WM_NCDESTROY, WM_SIZE,
                WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK, WTS_SESSION_UNLOCK,
            },
        },
    };

    struct Host {
        window: WebviewWindow,
        state: Visibility,
    }

    pub fn attach(window: WebviewWindow) {
        let hwnd = match window.hwnd() {
            Ok(hwnd) => hwnd,
            Err(error) => {
                eprintln!("Cannot get main window handle: {error}");
                return;
            }
        };
        let host = Box::into_raw(Box::new(Host {
            window,
            state: Visibility::default(),
        }));
        unsafe {
            if !SetWindowSubclass(hwnd, Some(window_proc), 1, host as usize).as_bool() {
                drop(Box::from_raw(host));
                eprintln!("Cannot install main window visibility handler");
                return;
            }
            if let Err(error) = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) {
                eprintln!("Cannot register session notifications: {error}");
            }
        }
    }

    unsafe extern "system" fn window_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        id: usize,
        data: usize,
    ) -> LRESULT {
        let host = data as *mut Host;
        let event = match (message, wparam.0 as u32) {
            (WM_SIZE, SIZE_MINIMIZED) => Some(Event::Minimize),
            (WM_SIZE, SIZE_RESTORED | SIZE_MAXIMIZED) => Some(Event::Restore),
            (WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK) => Some(Event::Lock),
            (WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK) => Some(Event::Unlock),
            (WM_NCDESTROY, _) => {
                let _ = RemoveWindowSubclass(hwnd, Some(window_proc), id);
                let _ = WTSUnRegisterSessionNotification(hwnd);
                drop(Box::from_raw(host));
                None
            }
            _ => None,
        };
        if let Some(visible) = event.and_then(|event| (*host).state.update(event)) {
            let window = (*host).window.clone();
            if let Err(error) = window.with_webview(move |webview| {
                if let Err(error) = webview.controller().SetIsVisible(visible) {
                    eprintln!("Cannot set WebView2 visibility: {error}");
                }
            }) {
                eprintln!("Cannot access main webview: {error}");
            }
        }
        DefSubclassProc(hwnd, message, wparam, lparam)
    }
}

#[cfg(test)]
mod tests {
    use super::{Event::*, Visibility};

    #[test]
    fn minimize_and_restore() {
        let mut state = Visibility::default();
        assert_eq!(state.update(Minimize), Some(false));
        assert_eq!(state.update(Restore), Some(true));
    }

    #[test]
    fn lock_and_unlock() {
        let mut state = Visibility::default();
        assert_eq!(state.update(Lock), Some(false));
        assert_eq!(state.update(Unlock), Some(true));
    }

    #[test]
    fn restore_while_locked() {
        let mut state = Visibility::default();
        assert_eq!(state.update(Minimize), Some(false));
        assert_eq!(state.update(Lock), None);
        assert_eq!(state.update(Restore), None);
        assert_eq!(state.update(Unlock), Some(true));
    }

    #[test]
    fn unlock_while_minimized() {
        let mut state = Visibility::default();
        assert_eq!(state.update(Lock), Some(false));
        assert_eq!(state.update(Minimize), None);
        assert_eq!(state.update(Unlock), None);
        assert_eq!(state.update(Restore), Some(true));
    }

    #[test]
    fn repeated_events_do_not_reapply_visibility() {
        let mut state = Visibility::default();
        assert_eq!(state.update(Lock), Some(false));
        assert_eq!(state.update(Lock), None);
        assert_eq!(state.update(Unlock), Some(true));
        assert_eq!(state.update(Unlock), None);
    }
}
