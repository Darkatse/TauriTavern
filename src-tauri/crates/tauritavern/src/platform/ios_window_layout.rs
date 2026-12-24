//! UIKit owns safe-area and keyboard geometry; WKWebView is an ordinary content view.
//! A host scroll view supplies UIKit's interactive keyboard-dismissal gesture.
use std::cell::{Cell, RefCell};

use dispatch2::DispatchQueue;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{ClassType, DefinedClass, MainThreadOnly, Message, define_class, msg_send, sel};
use objc2_foundation::{NSArray, NSData, NSObjectProtocol, NSPoint, NSRect, NSSize};
use objc2_ui_kit::{
    NSLayoutConstraint, UIColor, UIGestureRecognizer, UIGestureRecognizerDelegate,
    UIGestureRecognizerState, UIImage, UIImageView, UILayoutGuide, UILayoutPriorityDefaultHigh,
    UIPanGestureRecognizer, UIScrollView, UIScrollViewContentInsetAdjustmentBehavior,
    UIScrollViewKeyboardDismissMode, UIStatusBarStyle, UITraitCollection, UITraitEnvironment,
    UIView, UIViewAutoresizing, UIViewLayoutRegion, UIViewLayoutRegionAdaptivityAxis,
};
use tauri::{AppHandle, WebviewWindow};
use tt_adapter_media::window_backdrop::{BackdropStrip, StripEdge};
use tt_contracts::window_layout::{
    DrawerBar, DrawerBarEdge, DrawerBarItem, WindowBackdropRequest, WindowInsets, WindowSnapshot,
};

use super::ios_drawer_bar::{BarItem, NativeDrawerBar, SystemBar, resolve_items};
use super::window_layout::WallpaperRenderTarget;
use tt_domain::errors::DomainError;

struct WindowHostIvars {
    window: WebviewWindow,
    snapshot: RefCell<Option<WindowSnapshot>>,
    wallpaper_token: Cell<u64>,
    color: Cell<[u8; 4]>,
    color_view: Retained<UIView>,
    status_bar_style: Cell<UIStatusBarStyle>,
    strips: RefCell<Vec<VisibleStrip>>,
    /// The content viewport's edges, excluding the keyboard: the safe area, held below the
    /// display corners by `corner_top` while the page has no top bar.
    content: Retained<UILayoutGuide>,
    corner_top: RefCell<Option<Retained<NSLayoutConstraint>>>,
    drawer_bar: RefCell<Option<NativeDrawerBar>>,
    drawer_bar_items: RefCell<Vec<BarItem>>,
    installing: Cell<bool>,
}

struct VisibleStrip {
    view: Retained<UIImageView>,
    edge: StripEdge,
    average: [f32; 4],
}

define_class!(
    #[unsafe(super(UIView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = WindowHostIvars]
    struct WindowHost;

    unsafe impl NSObjectProtocol for WindowHost {}

    impl WindowHost {
        #[unsafe(method(layoutSubviews))]
        fn layout_subviews(&self) {
            unsafe { let _: () = msg_send![super(self), layoutSubviews]; }
            self.publish_window();
        }

        #[unsafe(method(traitCollectionDidChange:))]
        fn trait_collection_did_change(&self, previous: Option<&UITraitCollection>) {
            unsafe { let _: () = msg_send![super(self), traitCollectionDidChange: previous]; }
            self.update_status_bar_style();
        }
    }
);

struct KeyboardScrollViewIvars {
    webview: Retained<UIView>,
    /// Edge constraints to the window host's guides; includes `keyboard_constraint`.
    content_constraints: Vec<Retained<NSLayoutConstraint>>,
    /// Bottom edge follows the keyboard guide.
    keyboard_constraint: Retained<NSLayoutConstraint>,
    /// While the host pan is active the content height is held constant. WebKit treats every
    /// view-height change as a stylesheet-environment change (full style rebuild), and Safari
    /// likewise relayouts only when the keyboard settles, not while the finger drags it.
    held_height: RefCell<Option<Retained<NSLayoutConstraint>>>,
}

define_class!(
    #[unsafe(super(UIScrollView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = KeyboardScrollViewIvars]
    struct KeyboardScrollView;

    unsafe impl NSObjectProtocol for KeyboardScrollView {}

    unsafe impl UIGestureRecognizerDelegate for KeyboardScrollView {
        #[unsafe(method(gestureRecognizer:shouldRecognizeSimultaneouslyWithGestureRecognizer:))]
        fn recognize_with_scroll_view(
            &self,
            gesture: &UIGestureRecognizer,
            other: &UIGestureRecognizer,
        ) -> bool {
            let pan: &UIGestureRecognizer = &self.panGestureRecognizer();
            let selector = sel!(gestureRecognizer:shouldRecognizeSimultaneouslyWithGestureRecognizer:);
            // WebKit's overflow regions and text editors own their own pans.
            // Scrolling those regions must also allow UIKit to dismiss the keyboard.
            if gesture == pan && other.view().is_some_and(|view| {
                view.downcast_ref::<UIScrollView>().is_some_and(|scroll| {
                    let other_pan: &UIGestureRecognizer = &scroll.panGestureRecognizer();
                    other == other_pan
                })
            }) {
                true
            } else if UIScrollView::class().instance_method(selector).is_some() {
                // Preserve UIKit's own rules where it implements this optional method.
                unsafe {
                    msg_send![super(self), gestureRecognizer: gesture,
                        shouldRecognizeSimultaneouslyWithGestureRecognizer: other]
                }
            } else {
                false
            }
        }
    }

    impl KeyboardScrollView {
        // This view owns a pan, not scrollable content. `alwaysBounceVertical`
        // only lets the pan begin; UIKit's interactive dismissal follows the pan
        // independently of the content offset, and an empty bounce would make
        // WebKit recompute visible geometry and styles every frame. If UIKit ever
        // bypasses this setter, the bounce and its cost return; nothing breaks.
        #[unsafe(method(setContentOffset:))]
        fn set_content_offset(&self, _offset: NSPoint) {}

        #[unsafe(method(hostPanChanged:))]
        fn host_pan_changed(&self, pan: &UIPanGestureRecognizer) {
            match pan.state() {
                UIGestureRecognizerState::Began => self.hold_content_height(),
                UIGestureRecognizerState::Ended | UIGestureRecognizerState::Cancelled => {
                    self.follow_keyboard()
                }
                _ => {}
            }
        }

        #[unsafe(method(didAddSubview:))]
        fn did_add_subview(&self, subview: &UIView) {
            unsafe { let _: () = msg_send![super(self), didAddSubview: subview]; }
            if std::ptr::eq(subview, &*self.ivars().webview) {
                // Element fullscreen reparents WKWebView, which deactivates its edge constraints.
                // Initial installation and fullscreen return both activate this same content policy.
                // A height held for a pan is the view's own constraint and survives reparenting.
                if let Some(held) = self.ivars().held_height.borrow_mut().take() {
                    held.setActive(false);
                }
                NSLayoutConstraint::activateConstraints(
                    &NSArray::from_retained_slice(&self.ivars().content_constraints),
                    self.mtm(),
                );
                self.setNeedsLayout();
            }
        }
    }
);

impl KeyboardScrollView {
    fn hold_content_height(&self) {
        let mut held = self.ivars().held_height.borrow_mut();
        if held.is_some() {
            return;
        }
        let height = self.ivars().webview.bounds().size.height;
        let constraint = self
            .ivars()
            .webview
            .heightAnchor()
            .constraintEqualToConstant(height);
        self.ivars().keyboard_constraint.setActive(false);
        constraint.setActive(true);
        *held = Some(constraint);
    }

    fn follow_keyboard(&self) {
        let Some(constraint) = self.ivars().held_height.borrow_mut().take() else {
            return;
        };
        constraint.setActive(false);
        self.ivars().keyboard_constraint.setActive(true);
    }
}

thread_local! {
    static MAIN_HOST: RefCell<Option<Retained<WindowHost>>> = const { RefCell::new(None) };
}

impl WindowHost {
    fn set_color(&self, color: [u8; 4]) {
        self.ivars().color.set(color);
        let [red, green, blue, alpha] = color.map(|channel| f64::from(channel) / 255.0);
        self.ivars()
            .color_view
            .setBackgroundColor(Some(&UIColor::colorWithRed_green_blue_alpha(
                red, green, blue, alpha,
            )));
    }

    fn base_rgb(&self) -> [f64; 3] {
        let base = self
            .backgroundColor()
            .expect("Wry sets the web view's background")
            .resolvedColorWithTraitCollection(&self.traitCollection());
        let [mut red, mut green, mut blue, mut alpha] = [0.0; 4];
        unsafe {
            base.getRed_green_blue_alpha(&mut red, &mut green, &mut blue, &mut alpha);
        }
        [red, green, blue]
    }

    fn update_status_bar_style(&self) {
        // The status bar sits in the vertical bar, which also holds the drawers.
        let drawer_bar = self
            .ivars()
            .snapshot
            .borrow()
            .as_ref()
            .and_then(|snapshot| snapshot.drawer_bar);
        let status_bar_edge = match drawer_bar.map(|bar| bar.edge) {
            Some(DrawerBarEdge::Left) => StripEdge::Left,
            Some(DrawerBarEdge::Right) => StripEdge::Right,
            Some(DrawerBarEdge::Top) | None => StripEdge::Top,
        };
        let average = self
            .ivars()
            .strips
            .borrow()
            .iter()
            .find(|strip| strip.edge == status_bar_edge)
            .map(|strip| strip.average)
            .unwrap_or([0.0; 4]);
        let base = self.base_rgb();
        let color = self
            .ivars()
            .color
            .get()
            .map(|channel| f64::from(channel) / 255.0);
        let linear: [f64; 3] = std::array::from_fn(|index| {
            let page = color[index] * color[3] + (1.0 - color[3]) * base[index];
            let srgb = f64::from(average[index]) + (1.0 - f64::from(average[3])) * page;
            if srgb <= 0.04045 {
                srgb / 12.92
            } else {
                ((srgb + 0.055) / 1.055).powf(2.4)
            }
        });
        let style = if 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2] > 0.179 {
            UIStatusBarStyle::DarkContent
        } else {
            UIStatusBarStyle::LightContent
        };
        if self.ivars().status_bar_style.replace(style) == style {
            return;
        }
        if let Some(bar) = self.ivars().drawer_bar.borrow().as_ref() {
            bar.set_status_bar_style(style);
        }
        if let Some(controller) = self.window().and_then(|window| window.rootViewController()) {
            controller.setNeedsStatusBarAppearanceUpdate();
        }
    }

    /// While the host draws the drawers the page has no top bar, and the content guide's top
    /// takes UIKit's corner-adapted safe area. Returns whether the guide moves.
    fn avoid_corners(&self, avoid: bool) -> bool {
        let mut slot = self.ivars().corner_top.borrow_mut();
        if slot
            .as_ref()
            .is_some_and(|constraint| constraint.isActive())
            == avoid
        {
            return false;
        }
        let constraint = slot.get_or_insert_with(|| {
            let corners = self.layoutGuideForLayoutRegion(
                &UIViewLayoutRegion::safeAreaLayoutRegionWithCornerAdaptation(
                    UIViewLayoutRegionAdaptivityAxis::Vertical,
                ),
            );
            self.ivars()
                .content
                .topAnchor()
                .constraintGreaterThanOrEqualToAnchor(&corners.topAnchor())
        });
        constraint.setActive(avoid);
        true
    }

    fn place_drawer_bar(&self, system_bar: Option<SystemBar>) {
        let mut slot = self.ivars().drawer_bar.borrow_mut();
        let Some(system_bar) = system_bar else {
            if let Some(bar) = slot.as_mut() {
                bar.set_shown(false);
            }
            return;
        };
        if let Some(stale) = slot.take_if(|bar| bar.edge() != system_bar.edge) {
            stale.remove();
        }
        match slot.as_mut() {
            Some(bar) => bar.set_shown(true),
            None => {
                let mut bar =
                    NativeDrawerBar::install(self, system_bar, self.ivars().window.clone());
                bar.set_items(&self.ivars().drawer_bar_items.borrow());
                bar.set_status_bar_style(self.ivars().status_bar_style.get());
                *slot = Some(bar);
            }
        }
    }

    fn set_drawer_bar_items(&self, items: Vec<DrawerBarItem>) -> Result<(), DomainError> {
        let items = resolve_items(items)?;
        if let Some(bar) = self.ivars().drawer_bar.borrow_mut().as_mut() {
            bar.set_items(&items);
        }
        *self.ivars().drawer_bar_items.borrow_mut() = items;
        Ok(())
    }

    fn clear_strips(&self) {
        for strip in self.ivars().strips.borrow_mut().drain(..) {
            strip.view.removeFromSuperview();
        }
    }

    fn publish_window(&self) {
        if self.ivars().installing.get() {
            return;
        }
        let Some(window) = self.window() else { return };
        let drawer_bar = SystemBar::hosting_drawers(self);
        if self.avoid_corners(drawer_bar.is_some()) {
            // The next layout pass publishes the settled content edges.
            self.setNeedsLayout();
            return;
        }
        let scale = window.screen().scale();
        let bounds = self.bounds();
        let content = self.ivars().content.layoutFrame();
        let pixels = |points: f64| (points * scale).round() as u32;
        let mut next = WindowSnapshot {
            revision: 0,
            width: pixels(bounds.size.width),
            height: pixels(bounds.size.height),
            scale,
            insets: WindowInsets {
                top: pixels(content.origin.y),
                right: pixels(bounds.size.width - content.origin.x - content.size.width),
                bottom: pixels(bounds.size.height - content.origin.y - content.size.height),
                left: pixels(content.origin.x),
            },
            drawer_bar: drawer_bar.map(|bar| DrawerBar { edge: bar.edge }),
        };
        if next.width == 0 || next.height == 0 {
            return;
        }
        let mut current = self.ivars().snapshot.borrow_mut();
        if let Some(current) = current.as_ref() {
            next.revision = current.revision;
            if current == &next {
                return;
            }
        }
        next.revision += 1;
        *current = Some(next.clone());
        drop(current);
        self.place_drawer_bar(drawer_bar);
        self.clear_strips();
        self.update_status_bar_style();
        let json = serde_json::to_string(&next).expect("finite window geometry");
        if let Err(error) = self.ivars().window.eval(format!(
            "window.dispatchEvent(new CustomEvent('tt-window-changed',{{detail:{json}}}));"
        )) {
            tracing::warn!("Publish iOS window snapshot: {error}");
        }
    }
}

extern "C-unwind" fn preferred_status_bar_style(_: &AnyObject, _: Sel) -> UIStatusBarStyle {
    MAIN_HOST.with(|slot| {
        slot.borrow()
            .as_ref()
            .map(|host| host.ivars().status_bar_style.get())
            .unwrap_or(UIStatusBarStyle::Default)
    })
}

/// Tao owns the root controller but does not yet expose its status bar style.
unsafe fn install_status_bar_style() {
    let class =
        AnyClass::get(c"TaoUIViewController").expect("TaoUIViewController is not installed");
    // UIStatusBarStyle is NSInteger, a 64-bit integer on supported iOS targets.
    let implementation = unsafe {
        std::mem::transmute::<extern "C-unwind" fn(&AnyObject, Sel) -> UIStatusBarStyle, Imp>(
            preferred_status_bar_style,
        )
    };
    let added = unsafe {
        objc2::ffi::class_addMethod(
            class as *const AnyClass as *mut AnyClass,
            sel!(preferredStatusBarStyle),
            implementation,
            c"q@:".as_ptr(),
        )
    };
    assert!(
        added.as_bool(),
        "TaoUIViewController already defines preferredStatusBarStyle; integrate its implementation instead"
    );
}

/// Called once after Wry has installed its WKWebView, on the UIKit main thread.
pub unsafe fn install(webview: &UIView, window: WebviewWindow) {
    unsafe {
        install_status_bar_style();
    }
    let parent = webview.superview().expect("WKWebView must have a parent");
    let mtm = webview.mtm();
    let allocated = WindowHost::alloc(mtm).set_ivars(WindowHostIvars {
        window,
        snapshot: RefCell::new(None),
        wallpaper_token: Cell::new(0),
        color: Cell::default(),
        color_view: UIView::initWithFrame(UIView::alloc(mtm), parent.bounds()),
        status_bar_style: Cell::new(UIStatusBarStyle::Default),
        strips: RefCell::new(Vec::new()),
        content: UILayoutGuide::new(mtm),
        corner_top: RefCell::new(None),
        drawer_bar: RefCell::new(None),
        drawer_bar_items: RefCell::new(Vec::new()),
        installing: Cell::new(true),
    });
    let host: Retained<WindowHost> =
        unsafe { msg_send![super(allocated), initWithFrame: parent.bounds()] };
    // Read, not repeated: Wry owns the color that shows through a transparent page.
    host.setBackgroundColor(webview.backgroundColor().as_deref());
    host.set_color([0, 0, 0, 255]);
    let color_view = &host.ivars().color_view;
    let fill = UIViewAutoresizing::FlexibleWidth | UIViewAutoresizing::FlexibleHeight;
    host.setAutoresizingMask(fill);
    color_view.setAutoresizingMask(fill);
    host.addSubview(color_view);
    parent.addSubview(&host);
    let content = &host.ivars().content;
    host.addLayoutGuide(content);
    let safe = host.safeAreaLayoutGuide();
    // Yields to the corner constraint; the safe area stays the floor.
    let safe_top = content
        .topAnchor()
        .constraintEqualToAnchor(&safe.topAnchor());
    safe_top.setPriority(UILayoutPriorityDefaultHigh);
    NSLayoutConstraint::activateConstraints(
        &NSArray::from_retained_slice(&[
            safe_top,
            content
                .topAnchor()
                .constraintGreaterThanOrEqualToAnchor(&safe.topAnchor()),
            content
                .leadingAnchor()
                .constraintEqualToAnchor(&safe.leadingAnchor()),
            content
                .trailingAnchor()
                .constraintEqualToAnchor(&safe.trailingAnchor()),
            content
                .bottomAnchor()
                .constraintEqualToAnchor(&safe.bottomAnchor()),
        ]),
        mtm,
    );
    webview.setAutoresizingMask(UIViewAutoresizing::empty());
    webview.setTranslatesAutoresizingMaskIntoConstraints(false);
    // The guide rests at the bottom safe area when a docked keyboard is absent.
    // Floating/undocked keyboards do not reserve the entire viewport.
    let keyboard = host.keyboardLayoutGuide();
    let keyboard_constraint = webview
        .bottomAnchor()
        .constraintEqualToAnchor(&keyboard.topAnchor());
    let content_constraints = vec![
        webview
            .topAnchor()
            .constraintEqualToAnchor(&content.topAnchor()),
        webview
            .leadingAnchor()
            .constraintEqualToAnchor(&content.leadingAnchor()),
        webview
            .trailingAnchor()
            .constraintEqualToAnchor(&content.trailingAnchor()),
        keyboard_constraint.clone(),
    ];
    let allocated = KeyboardScrollView::alloc(mtm).set_ivars(KeyboardScrollViewIvars {
        webview: webview.retain(),
        content_constraints,
        keyboard_constraint,
        held_height: RefCell::new(None),
    });
    let keyboard_scroll: Retained<KeyboardScrollView> =
        unsafe { msg_send![super(allocated), initWithFrame: host.bounds()] };
    keyboard_scroll.setAutoresizingMask(fill);
    keyboard_scroll
        .setContentInsetAdjustmentBehavior(UIScrollViewContentInsetAdjustmentBehavior::Never);
    keyboard_scroll.setAlwaysBounceVertical(true);
    keyboard_scroll.setShowsVerticalScrollIndicator(false);
    keyboard_scroll.setShowsHorizontalScrollIndicator(false);
    keyboard_scroll.setScrollsToTop(false);
    keyboard_scroll.setDelaysContentTouches(false);
    keyboard_scroll
        .panGestureRecognizer()
        .setCancelsTouchesInView(false);
    keyboard_scroll.setKeyboardDismissMode(UIScrollViewKeyboardDismissMode::Interactive);
    unsafe {
        keyboard_scroll
            .panGestureRecognizer()
            .addTarget_action(&keyboard_scroll, sel!(hostPanChanged:));
    }
    // The pan stays full-window; only the host's guides size the content viewport.
    host.addSubview(&keyboard_scroll);
    keyboard_scroll.addSubview(webview);
    MAIN_HOST.with(|slot| *slot.borrow_mut() = Some(host.clone()));
    host.update_status_bar_style();
    host.setNeedsLayout();
    // Publishing must wait for `with_webview` to release its window-id lock.
    DispatchQueue::main().exec_async(|| {
        MAIN_HOST.with(|slot| {
            if let Some(host) = slot.borrow().as_ref() {
                host.ivars().installing.set(false);
                host.setNeedsLayout();
            }
        });
    });
}

async fn with_host<T: Send + 'static>(
    app: &AppHandle,
    action: impl FnOnce(&WindowHost) -> Result<T, DomainError> + Send + 'static,
) -> Result<T, DomainError> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let result = MAIN_HOST.with(|slot| {
            let slot = slot.borrow();
            let host = slot
                .as_ref()
                .ok_or_else(|| failure("host is not installed"))?;
            action(host)
        });
        let _ = sender.send(result);
    })
    .map_err(failure)?;
    receiver.await.map_err(failure)?
}

fn failure(error: impl std::fmt::Display) -> DomainError {
    DomainError::InternalError(format!("iOS window layout: {error}"))
}

pub async fn snapshot(app: &AppHandle) -> Result<WindowSnapshot, DomainError> {
    with_host(app, |host| {
        host.ivars()
            .snapshot
            .borrow()
            .clone()
            .ok_or_else(|| failure("window is not laid out"))
    })
    .await
}

pub(super) async fn set_drawer_bar_items(
    app: &AppHandle,
    items: Vec<DrawerBarItem>,
) -> Result<(), DomainError> {
    with_host(app, move |host| host.set_drawer_bar_items(items)).await
}

pub(super) async fn begin_backdrop(
    app: &AppHandle,
    request: &WindowBackdropRequest,
) -> Result<Option<WallpaperRenderTarget>, DomainError> {
    let window_revision = request.window_revision;
    let color = request.color;
    let replace_wallpaper = request.wallpaper.is_some();
    with_host(app, move |host| {
        let window = host.ivars().snapshot.borrow().clone();
        let Some(window) = window.filter(|window| window.revision == window_revision) else {
            return Ok(None);
        };
        host.set_color(color);
        if replace_wallpaper {
            host.ivars()
                .wallpaper_token
                .set(host.ivars().wallpaper_token.get() + 1);
            host.clear_strips();
        }
        host.update_status_bar_style();
        Ok(Some(WallpaperRenderTarget {
            window,
            token: host.ivars().wallpaper_token.get(),
        }))
    })
    .await
}

pub(super) async fn apply_backdrop(
    app: &AppHandle,
    target: WallpaperRenderTarget,
    strips: Vec<BackdropStrip>,
) -> Result<(), DomainError> {
    with_host(app, move |host| {
        let current = host.ivars().snapshot.borrow();
        let Some(snapshot) = current.as_ref() else {
            return Ok(());
        };
        if snapshot.revision != target.window.revision
            || host.ivars().wallpaper_token.get() != target.token
        {
            // Superseded window/wallpaper renders are expected and never reach the view tree.
            return Ok(());
        }
        let scale = snapshot.scale;
        drop(current);
        let mut visible = Vec::new();
        for strip in strips {
            let image = UIImage::imageWithData_scale(&NSData::with_bytes(&strip.png), scale)
                .ok_or_else(|| failure("invalid backdrop PNG"))?;
            let view = UIImageView::initWithImage(UIImageView::alloc(host.mtm()), Some(&image));
            view.setFrame(NSRect::new(
                NSPoint::new(strip.x as f64 / scale, strip.y as f64 / scale),
                NSSize::new(strip.width as f64 / scale, strip.height as f64 / scale),
            ));
            visible.push(VisibleStrip {
                view,
                edge: strip.edge,
                average: strip.average,
            });
        }
        // Decode every strip before replacing the visible set; failures leave no partial views.
        host.clear_strips();
        for strip in &visible {
            host.insertSubview_aboveSubview(&strip.view, &host.ivars().color_view);
        }
        *host.ivars().strips.borrow_mut() = visible;
        host.update_status_bar_style();
        Ok(())
    })
    .await
}
