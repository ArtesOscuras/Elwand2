"""Native macOS window for the Elwand 2 UI (WKWebView).

The app bundle owns the window: the Dock icon, the menu bar name and the
Cmd+Tab entry show Elwand's own icon/name instead of a Chrome app-mode window.
Only imported on macOS; uses PyObjC (AppKit/WebKit).
"""

from __future__ import annotations

import signal


def _build_menu(app) -> None:
    from AppKit import NSMenu, NSMenuItem

    main_menu = NSMenu.alloc().init()

    def add_menu(title: str, entries: list[tuple[str, str, str]]) -> None:
        item = NSMenuItem.alloc().init()
        menu = NSMenu.alloc().initWithTitle_(title)
        for label, action, key in entries:
            menu.addItem_(
                NSMenuItem.alloc().initWithTitle_action_keyEquivalent_(
                    label, action, key
                )
            )
        item.setSubmenu_(menu)
        main_menu.addItem_(item)

    add_menu(
        "Elwand 2",
        [
            ("Hide Elwand 2", "hide:", "h"),
            ("Quit Elwand 2", "terminate:", "q"),
        ],
    )
    add_menu(
        "Edit",
        [
            ("Cut", "cut:", "x"),
            ("Copy", "copy:", "c"),
            ("Paste", "paste:", "v"),
            ("Select All", "selectAll:", "a"),
        ],
    )
    add_menu(
        "Window",
        [
            ("Minimize", "performMiniaturize:", "m"),
            ("Close", "performClose:", "w"),
        ],
    )
    app.setMainMenu_(main_menu)


def run_window(url: str, title: str = "Elwand 2") -> int:
    """Show ``url`` in a native window and block until it is closed."""
    from AppKit import (
        NSApplication,
        NSApplicationActivationPolicyRegular,
        NSApplicationDefined,
        NSAppearance,
        NSBackingStoreBuffered,
        NSEvent,
        NSScreen,
        NSTimer,
        NSTerminateCancel,
        NSViewHeightSizable,
        NSViewWidthSizable,
        NSWindow,
        NSWindowStyleMaskClosable,
        NSWindowStyleMaskMiniaturizable,
        NSWindowStyleMaskResizable,
        NSWindowStyleMaskTitled,
    )
    from Foundation import NSMakeRect, NSObject, NSURL, NSURLRequest
    from WebKit import WKWebView, WKWebViewConfiguration

    app = NSApplication.sharedApplication()
    app.setActivationPolicy_(NSApplicationActivationPolicyRegular)

    width, height = 1280.0, 840.0
    x, y = 80.0, 80.0
    screen = NSScreen.mainScreen()
    if screen is not None:
        frame = screen.visibleFrame()
        origin = frame.origin
        size = frame.size
        width = min(1440.0, max(980.0, size.width * 0.9))
        height = min(900.0, max(640.0, size.height * 0.88))
        x = origin.x + (size.width - width) / 2.0
        y = origin.y + (size.height - height) / 2.0

    def _request_stop() -> None:
        # NSApplication.stop() alone does not make run() return; a queued
        # dummy event wakes the loop so the main Python cleanup can run.
        event = NSEvent.otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2_(
            NSApplicationDefined,
            (0.0, 0.0),
            0,
            0.0,
            0,
            None,
            0,
            0,
            0,
        )
        if event is not None:
            app.postEvent_atStart_(event, True)
        app.stop_(None)

    style = (
        NSWindowStyleMaskTitled
        | NSWindowStyleMaskClosable
        | NSWindowStyleMaskMiniaturizable
        | NSWindowStyleMaskResizable
    )
    window = NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(
        NSMakeRect(x, y, width, height),
        style,
        NSBackingStoreBuffered,
        False,
    )
    window.setTitle_(title)
    window.setMinSize_((960.0, 620.0))
    window.setReleasedWhenClosed_(False)
    try:
        appearance = NSAppearance.appearanceNamed_("NSAppearanceNameDarkAqua")
        if appearance is not None:
            window.setAppearance_(appearance)
    except Exception:
        pass

    class Delegate(NSObject):
        # Stop the run loop instead of NSApp terminating the process so the
        # launcher's finally block still stops the server and mitmdump.
        def windowWillClose_(self, notification):
            _request_stop()

        def applicationShouldTerminate_(self, sender):
            _request_stop()
            return NSTerminateCancel

    class Tick(NSObject):
        # Periodic Python callback so pending POSIX signals are delivered
        # while NSApplication.run() is blocked in C.
        def tick_(self, timer):
            pass

    delegate = Delegate.alloc().init()
    app.setDelegate_(delegate)
    window.setDelegate_(delegate)
    _build_menu(app)

    content = window.contentView()
    configuration = WKWebViewConfiguration.alloc().init()
    webview = WKWebView.alloc().initWithFrame_configuration_(
        content.bounds(), configuration
    )
    webview.setAutoresizingMask_(NSViewWidthSizable | NSViewHeightSizable)
    content.addSubview_(webview)

    target = NSURL.URLWithString_(url)
    if target is not None:
        webview.loadRequest_(NSURLRequest.requestWithURL_(target))

    def _stop(signum, frame):  # noqa: ARG001
        _request_stop()

    old_term = signal.getsignal(signal.SIGTERM)
    old_int = signal.getsignal(signal.SIGINT)
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    tick = Tick.alloc().init()
    timer = NSTimer.scheduledTimerWithTimeInterval_target_selector_userInfo_repeats_(
        0.4, tick, "tick:", None, True
    )
    try:
        window.makeKeyAndOrderFront_(None)
        app.activateIgnoringOtherApps_(True)
        app.run()
    finally:
        timer.invalidate()
        signal.signal(signal.SIGTERM, old_term)
        signal.signal(signal.SIGINT, old_int)
    return 0
