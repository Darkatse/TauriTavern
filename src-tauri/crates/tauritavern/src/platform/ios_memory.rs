//! UIKit's background transition excludes temporary interruptions such as Control Center.
use std::ptr::NonNull;

use block2::RcBlock;
use objc2_foundation::{NSNotification, NSNotificationCenter};
use objc2_ui_kit::{
    UIApplicationDidEnterBackgroundNotification, UIApplicationDidReceiveMemoryWarningNotification,
};

#[derive(Clone, Copy)]
pub enum MemoryEvent {
    Background,
    Warning,
}

/// Installed once with the app repositories. The default center owns both observers for
/// the lifetime of the process. The handler must only schedule work and hold weak owners.
pub fn observe(handler: impl Fn(MemoryEvent) + Send + Sync + Clone + 'static) {
    let center = NSNotificationCenter::defaultCenter();
    // SAFETY: Both names are immutable UIKit constants. Neither a sender filter nor a
    // queue is supplied. The block captures only a thread-safe handler and the event.
    unsafe {
        for (name, event) in [
            (
                UIApplicationDidEnterBackgroundNotification,
                MemoryEvent::Background,
            ),
            (
                UIApplicationDidReceiveMemoryWarningNotification,
                MemoryEvent::Warning,
            ),
        ] {
            let handler = handler.clone();
            let block = RcBlock::new(move |_: NonNull<NSNotification>| handler(event));
            let _observer =
                center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &block);
        }
    }
}
