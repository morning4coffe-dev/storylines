var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            // Browser WebGPU device bring-up, SkiaSharp-Graphite-style: create the adapter+device in JavaScript
            // (navigator.gpu, awaited as a Task via [JSImport]) and graft the JS GPUDevice into emdawnwebgpu's C
            // handle table via emdawnwebgpu's own WebGPU.importJsDevice (Module.WebGPU, an exported runtime method). This avoids the
            // in-WASM wgpuInstanceProcessEvents pump, which hangs when driven from a managed call stack on the browser.
            class WebGpuInit {
                // emdawnwebgpu's runtime object, from whichever copy the app links (Uno's, or SkiaSharp's when it brings one).
                static get webGpu() {
                    var _a;
                    return (_a = window.Module) === null || _a === void 0 ? void 0 : _a.WebGPU;
                }
                // Counts a presented frame until the queue has finished everything submitted so far (the queue is FIFO, so
                // that covers the frame's own work).
                static trackPresentedFrame(queuePtr) {
                    const queue = WebGpuInit.getJsObject(queuePtr);
                    if (!queue || typeof queue.onSubmittedWorkDone !== "function") {
                        return;
                    }
                    WebGpuInit.framesInFlight++;
                    const done = () => { WebGpuInit.framesInFlight--; };
                    queue.onSubmittedWorkDone().then(done, done);
                }
                static presentedFramesInFlight() {
                    return WebGpuInit.framesInFlight;
                }
                // Returns the imported WGPUDevice pointer (as an unsigned int), or 0 on failure. instancePtr is a real
                // wgpuCreateInstance handle created on the managed side; it becomes the imported device's EventSource parent.
                static async createImportedDevice(instancePtr) {
                    var _a, _b;
                    try {
                        const gpu = navigator.gpu;
                        if (!gpu) {
                            console.error("WebGpuInit: navigator.gpu is unavailable");
                            return 0;
                        }
                        const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
                        if (!adapter) {
                            console.error("WebGpuInit: navigator.gpu.requestAdapter returned null");
                            return 0;
                        }
                        // Request timestamp-query when the adapter offers it: it is the only way to read REAL GPU pass
                        // durations in the browser (the frame-phase log is CPU-only, so a GPU-bound frame merely shows up
                        // as time blocked in submit/present). Requesting it costs nothing; the queries themselves are
                        // written only when UNO_WEBGPU_GPUTIME=1. Chrome also gates this behind
                        // --enable-dawn-features=allow_unsafe_apis.
                        const requiredFeatures = [];
                        if ((_b = (_a = adapter.features) === null || _a === void 0 ? void 0 : _a.has) === null || _b === void 0 ? void 0 : _b.call(_a, "timestamp-query")) {
                            requiredFeatures.push("timestamp-query");
                        }
                        const device = await adapter.requestDevice({ requiredFeatures });
                        if (!device) {
                            console.error("WebGpuInit: adapter.requestDevice returned null");
                            return 0;
                        }
                        // A lost device otherwise only shows up later as every async operation aborting, with no reason given.
                        device.lost.then((info) => console.error("WebGpuInit: device lost (" + info.reason + "): " + info.message));
                        device.addEventListener("uncapturederror", (e) => { var _a; return console.error("WebGpuInit: uncaptured error: " + ((_a = e.error) === null || _a === void 0 ? void 0 : _a.message)); });
                        const webGpu = WebGpuInit.webGpu;
                        if (!webGpu || typeof webGpu.importJsDevice !== "function") {
                            console.error("WebGpuInit: Module.WebGPU.importJsDevice is missing (WebGPU not exported as a runtime method?)");
                            return 0;
                        }
                        const devicePtr = webGpu.importJsDevice(device, instancePtr) >>> 0;
                        console.log("WebGpuInit: imported device ptr=" + devicePtr);
                        return devicePtr;
                    }
                    catch (e) {
                        console.error("WebGpuInit: device creation failed: " + e);
                        return 0;
                    }
                }
                // Returns the live JS object emdawn's handle table holds for a wgpu handle pointer (reverse of import).
                static getJsObject(handlePtr) {
                    var _a, _b, _c;
                    return (_c = (_b = (_a = WebGpuInit.webGpu) === null || _a === void 0 ? void 0 : _a.Internals) === null || _b === void 0 ? void 0 : _b.jsObjects[handlePtr >>> 0]) !== null && _c !== void 0 ? _c : null;
                }
                // Creates the offscreen resolve texture in JS (JS-primary) and imports it into emdawn's handle table.
                static createAndImportOffscreenTexture(device, width, height, usage) {
                    const webGpu = WebGpuInit.webGpu;
                    if (!webGpu || typeof webGpu.importJsTexture !== "function") {
                        console.error("WebGpuInit.createAndImportOffscreenTexture: Module.WebGPU.importJsTexture is missing");
                        return 0;
                    }
                    const tex = device.createTexture({
                        size: { width: width, height: height, depthOrArrayLayers: 1 },
                        format: "rgba8unorm",
                        sampleCount: 1,
                        usage: usage >>> 0,
                    });
                    return webGpu.importJsTexture(tex, 0) >>> 0;
                }
                // Maps a readback buffer (by its wgpu handle ptr) off the event loop and inspects it as RGBA8 (rows padded to
                // bytesPerRow). Returns the count of non-transparent pixels (alpha != 0), or -1 on failure, logs luminance
                // min/max, and stashes a PNG data-URL of the frame on window.__unoLastFramePng so a headless driver can save
                // an actual screenshot — the only way to observe WebGPU output where SwiftShader can't composite the canvas.
                static async mapReadStats(bufferPtr, w, h, bytesPerRow) {
                    try {
                        const buffer = WebGpuInit.getJsObject(bufferPtr);
                        if (!buffer) {
                            console.error("WebGpuInit.mapReadStats: no JS buffer for ptr=" + bufferPtr);
                            return -1;
                        }
                        await buffer.mapAsync(1 /* GPUMapMode.READ */);
                        const src = new Uint8Array(buffer.getMappedRange());
                        const rgba = new Uint8ClampedArray(w * h * 4);
                        let opaque = 0, lumMin = 255, lumMax = 0;
                        for (let y = 0; y < h; y++) {
                            const row = y * bytesPerRow;
                            for (let x = 0; x < w; x++) {
                                const s = row + x * 4, d = (y * w + x) * 4;
                                const r = src[s], g = src[s + 1], b = src[s + 2], a = src[s + 3];
                                rgba[d] = r;
                                rgba[d + 1] = g;
                                rgba[d + 2] = b;
                                rgba[d + 3] = a;
                                if (a !== 0) {
                                    opaque++;
                                }
                                const lum = (r + g + b) / 3 | 0;
                                if (lum < lumMin) {
                                    lumMin = lum;
                                }
                                if (lum > lumMax) {
                                    lumMax = lum;
                                }
                            }
                        }
                        buffer.unmap();
                        try {
                            const canvas = document.createElement("canvas");
                            canvas.width = w;
                            canvas.height = h;
                            canvas.getContext("2d").putImageData(new ImageData(rgba, w, h), 0, 0);
                            window.__unoLastFramePng = canvas.toDataURL("image/png");
                        }
                        catch (e) { /* PNG capture is best-effort */ }
                        console.log("WebGpuInit.mapReadStats: opaque=" + opaque + " lumMin=" + lumMin + " lumMax=" + lumMax);
                        return opaque;
                    }
                    catch (e) {
                        console.error("WebGpuInit.mapReadStats: failed: " + e);
                        return -1;
                    }
                }
                // Maps a readback buffer (by wgpu handle ptr) off the event loop and returns its first byteLen bytes as a
                // base64 string. Used by SnapshotAsync (RenderTargetBitmap) — the only way to complete a GPU->CPU map on
                // WASM's single JS thread. (base64 marshals cleanly as a string; adequate for occasional RTB.)
                static async mapReadBase64(bufferPtr, byteLen) {
                    const buffer = WebGpuInit.getJsObject(bufferPtr);
                    if (!buffer) {
                        console.error("WebGpuInit.mapReadBase64: no JS buffer for ptr=" + bufferPtr);
                        return "";
                    }
                    await buffer.mapAsync(1 /* GPUMapMode.READ */);
                    const src = new Uint8Array(buffer.getMappedRange()).subarray(0, byteLen);
                    let binary = "";
                    const chunk = 0x8000;
                    for (let i = 0; i < src.length; i += chunk) {
                        binary += String.fromCharCode.apply(null, src.subarray(i, i + chunk));
                    }
                    buffer.unmap();
                    return btoa(binary);
                }
            }
            WebGpuInit.framesInFlight = 0;
            Runtime.WebGpuInit = WebGpuInit;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            class Accessibility {
                static createLiveElement(kind) {
                    const element = document.createElement("div");
                    element.classList.add("uno-aria-live");
                    element.setAttribute("aria-live", kind);
                    return element;
                }
                /**
                 * Emits a diagnostic message to the console, but only when accessibility
                 * debug mode is enabled (see AccessibilityDebugger / enableDebugMode).
                 * Normal runs keep the browser console clean — these traces are only
                 * useful while developing the a11y layer and would otherwise be emitted
                 * on every focus change / DOM mutation, even when accessibility is off.
                 */
                static debugLog(message) {
                    if (Accessibility.debugModeEnabled) {
                        console.debug(message);
                    }
                }
                /**
                 * Same as debugLog, but uses console.warn for fallback/recovery paths
                 * (e.g. an element not yet flushed to the DOM). Gated behind debug mode
                 * so it does not spam the console during normal operation.
                 */
                static debugWarn(message) {
                    if (Accessibility.debugModeEnabled) {
                        console.warn(message);
                    }
                }
                static async setup() {
                    Accessibility.debugLog('[A11y] Accessibility.setup() — initializing accessibility subsystem');
                    const isMultithreaded = Runtime.WebAssemblyThreading.isThreadingEnabled();
                    const browserExports = Runtime.WebAssemblyWindowWrapper.getAssemblyExports();
                    // Wire up managed callbacks from WebAssemblyAccessibility.cs
                    const accessibilityExports = browserExports.Uno.UI.Runtime.WebAssemblyAccessibility;
                    this.managedEnableAccessibility = accessibilityExports.EnableAccessibilityAsync;
                    if (isMultithreaded) {
                        this.managedDisableAccessibility = accessibilityExports.DisableAccessibilityAsync;
                        this.managedIsAutoEnableAccessibility = accessibilityExports.IsAutoEnableAccessibilityAsync;
                        this.managedOnScroll = accessibilityExports.OnScrollAsync;
                        this.managedOnInvoke = accessibilityExports.OnInvokeAsync;
                        this.managedOnToggle = accessibilityExports.OnToggleAsync;
                        this.managedOnRangeValueChange = accessibilityExports.OnRangeValueChangeAsync;
                        this.managedOnTextInput = accessibilityExports.OnTextInputAsync;
                        this.managedOnTextSelectionChanged = accessibilityExports.OnTextSelectionChangedAsync;
                        this.managedOnExpandCollapse = accessibilityExports.OnExpandCollapseAsync;
                        this.managedOnSelection = accessibilityExports.OnSelectionAsync;
                        // The notification is applied later: one raised by a managed focus change would be stale and make managed focus chase itself.
                        this.managedOnFocus = (handle) => Accessibility.isFocusingFromManaged ? undefined : accessibilityExports.OnFocusAsync(handle);
                        this.managedOnBlur = accessibilityExports.OnBlurAsync;
                        this.managedOnSentinelFocus = accessibilityExports.OnFocusSentinelAsync;
                    }
                    else {
                        this.managedDisableAccessibility = accessibilityExports.DisableAccessibility;
                        this.managedIsAutoEnableAccessibility = accessibilityExports.IsAutoEnableAccessibility;
                        this.managedOnScroll = accessibilityExports.OnScroll;
                        this.managedOnInvoke = accessibilityExports.OnInvoke;
                        this.managedOnToggle = accessibilityExports.OnToggle;
                        this.managedOnRangeValueChange = accessibilityExports.OnRangeValueChange;
                        this.managedOnTextInput = accessibilityExports.OnTextInput;
                        this.managedOnTextSelectionChanged = accessibilityExports.OnTextSelectionChanged;
                        this.managedOnExpandCollapse = accessibilityExports.OnExpandCollapse;
                        this.managedOnSelection = accessibilityExports.OnSelection;
                        this.managedOnFocus = accessibilityExports.OnFocus;
                        this.managedOnBlur = accessibilityExports.OnBlur;
                        this.managedOnSentinelFocus = accessibilityExports.OnFocusSentinel;
                    }
                    this.containerElement = document.getElementById("uno-body");
                    // Create live regions for screen reader announcements
                    this.politeElement = Accessibility.createLiveElement("polite");
                    this.assertiveElement = Accessibility.createLiveElement("assertive");
                    this.containerElement.appendChild(this.politeElement);
                    this.containerElement.appendChild(this.assertiveElement);
                    const autoEnable = await this.managedIsAutoEnableAccessibility();
                    this.autoEnableAccessibility = autoEnable;
                    if (!autoEnable) {
                        Accessibility.addEnableAccessibilityButton();
                    }
                    // Create semantic DOM root container (hidden but accessible).
                    // Uses position:fixed to match the canvas coordinate system (which is also
                    // position:fixed). Width/height:100% ensures the container covers the full
                    // viewport so overflow:hidden doesn't clip semantic elements at 0×0.
                    this.semanticsRoot = document.createElement("div");
                    this.semanticsRoot.id = "uno-semantics-root";
                    this.semanticsRoot.style.position = "fixed";
                    this.semanticsRoot.style.top = "0";
                    this.semanticsRoot.style.left = "0";
                    this.semanticsRoot.style.width = "100%";
                    this.semanticsRoot.style.height = "100%";
                    this.semanticsRoot.style.overflow = "hidden";
                    this.semanticsRoot.style.opacity = "0";
                    this.semanticsRoot.style.pointerEvents = "none";
                    this.semanticsRoot.setAttribute("aria-label", "Application content");
                    this.containerElement.appendChild(this.semanticsRoot);
                    if (autoEnable) {
                        // Auto-enable accessibility without requiring user interaction.
                        // The C# EnableAccessibility() has retry logic for when
                        // Window/RootElement aren't ready yet.
                        Accessibility.debugLog('[A11y] Auto-enabling accessibility (FeatureConfiguration.AutomationPeer.AutoEnableAccessibility = true)');
                        // Set up first: a failed enable is rolled back through resetSemanticsRoot(), which removes them.
                        Runtime.LiveRegion.initialize();
                        this.managedEnableAccessibility()
                            .catch(() => console.warn("[A11y] Couldn't auto-enable accessibility"));
                    }
                }
                /// <summary>
                /// Enables or disables debug mode for the accessibility layer.
                /// When enabled, semantic elements are visible with outlines.
                /// </summary>
                static enableDebugMode(enabled) {
                    this.debugModeEnabled = enabled;
                    if (this.semanticsRoot) {
                        if (enabled) {
                            // Make semantic elements visible for debugging
                            this.semanticsRoot.style.opacity = "1";
                            this.semanticsRoot.style.pointerEvents = "none"; // Don't interfere with canvas clicks
                            this.semanticsRoot.classList.add("uno-a11y-debug");
                            // Apply debug styles to all semantic elements
                            const elements = this.semanticsRoot.querySelectorAll("[id^='uno-semantics-']");
                            elements.forEach((el) => {
                                el.style.outline = "2px solid rgba(0, 255, 0, 0.7)";
                                el.style.backgroundColor = "rgba(0, 255, 0, 0.1)";
                            });
                        }
                        else {
                            // Hide semantic elements again
                            this.semanticsRoot.style.opacity = "0";
                            this.semanticsRoot.style.pointerEvents = "";
                            this.semanticsRoot.classList.remove("uno-a11y-debug");
                            // Remove debug styles
                            const elements = this.semanticsRoot.querySelectorAll("[id^='uno-semantics-']");
                            elements.forEach((el) => {
                                el.style.outline = "";
                                el.style.backgroundColor = "";
                            });
                        }
                    }
                }
                /// <summary>
                /// Gets whether debug mode is currently enabled.
                /// </summary>
                static isDebugModeEnabled() {
                    return this.debugModeEnabled;
                }
                // Callback accessors for SemanticElements.ts
                static getCallbacks() {
                    return {
                        onInvoke: this.managedOnInvoke,
                        onToggle: this.managedOnToggle,
                        onRangeValueChange: this.managedOnRangeValueChange,
                        onTextInput: this.managedOnTextInput,
                        onTextSelectionChanged: this.managedOnTextSelectionChanged,
                        onExpandCollapse: this.managedOnExpandCollapse,
                        onSelection: this.managedOnSelection,
                        onFocus: this.managedOnFocus,
                        onBlur: this.managedOnBlur
                    };
                }
                static createSemanticElement(x, y, width, height, handle, isFocusable) {
                    let element = document.createElement("div");
                    element.style.position = "absolute";
                    element.addEventListener('wheel', (e) => {
                        // When scrolling with wheel, we want to prevent scroll events.
                        e.preventDefault();
                    }, { passive: false });
                    element.addEventListener('scroll', (e) => {
                        let element = e.target;
                        const state = this.scrollPortStates.get(element);
                        if (state) {
                            // The echo of a managed sync raises one scroll event: managed code is already at this position,
                            // and forwarding it would cancel in-flight animations or inertia. Any later event is a real scroll.
                            const echo = state.echo;
                            state.echo = null;
                            if (echo && echo.left === element.scrollLeft && echo.top === element.scrollTop) {
                                return;
                            }
                            state.left = element.scrollLeft;
                            state.top = element.scrollTop;
                        }
                        this.managedOnScroll(handle, element.scrollLeft, element.scrollTop);
                    });
                    Accessibility.updateElementFocusability(element, isFocusable);
                    element.style.left = `${x}px`;
                    element.style.top = `${y}px`;
                    element.style.width = `${width}px`;
                    element.style.height = `${height}px`;
                    //element.style.boxShadow = "inset 0px 0px 5px 0px red"; // FOR DEBUGGING ONLY.
                    element.id = `uno-semantics-${handle}`;
                    return element;
                }
                static updateElementFocusability(element, isFocusable) {
                    // Focusable controls participate in the natural tab order (tabindex="0").
                    // Non-focusable controls must NOT participate, but they may still need to be
                    // programmatically focusable (for screen-reader navigation / focus recovery),
                    // so they get tabindex="-1" rather than having the attribute removed —
                    // native <button>/<input>/<a> default to tabbable when no tabindex is set.
                    if (isFocusable) {
                        element.tabIndex = 0;
                    }
                    else {
                        element.tabIndex = -1;
                    }
                    // Semantic elements must NEVER have pointer-events: all.
                    // Mouse events must pass through to the canvas below.
                    // Keyboard focus (Tab) and screen reader navigation work
                    // independently of pointer-events.
                    element.style.pointerEvents = "none";
                    element.style.touchAction = "none";
                }
                static getSemanticElementByHandle(handle) {
                    return document.getElementById(`uno-semantics-${handle}`);
                }
                static announcePolite(text) {
                    Accessibility.announce(Accessibility.politeElement, text);
                }
                static announceAssertive(text) {
                    Accessibility.announce(Accessibility.assertiveElement, text);
                }
                static announce(ariaLiveElement, text) {
                    let child = document.createElement("div");
                    child.innerText = text;
                    ariaLiveElement.appendChild(child);
                    setTimeout(() => {
                        if (child.parentNode === ariaLiveElement) {
                            ariaLiveElement.removeChild(child);
                        }
                    }, 300);
                }
                static addEnableAccessibilityButton() {
                    // Create enable accessibility button (for screen reader activation)
                    this.enableAccessibilityButton = document.createElement("div");
                    this.enableAccessibilityButton.id = "uno-enable-accessibility";
                    this.enableAccessibilityButton.setAttribute("aria-live", "polite");
                    this.enableAccessibilityButton.setAttribute("role", "button");
                    this.enableAccessibilityButton.setAttribute("tabindex", "0");
                    this.enableAccessibilityButton.setAttribute("aria-label", "Enable accessibility");
                    this.enableAccessibilityButton.addEventListener("click", this.onEnableAccessibilityButtonClicked.bind(this));
                    // Also add a keydown listener so keyboard users can activate it via Enter/Space
                    this.enableAccessibilityButton.addEventListener("keydown", (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            this.onEnableAccessibilityButtonClicked(e);
                        }
                    });
                    // Prepend so the button is the first focusable element in the DOM,
                    // reachable by the very first Tab press (inspired by Flutter's
                    // DesktopSemanticsEnabler which prepends its placeholder to <body>).
                    this.containerElement.prepend(this.enableAccessibilityButton);
                }
                /**
                 * Tears the semantic DOM down again (see WebAssemblyAccessibility.DisableAccessibility).
                 * Used by runtime tests so accessibility does not stay on for every test that follows.
                 */
                static disableAccessibility() {
                    this.managedDisableAccessibility();
                }
                /**
                 * Called by the managed side once it has unhooked itself: removes every semantic element,
                 * the focus sentinels and the live regions, and brings the enable button back.
                 */
                static resetSemanticsRoot() {
                    var _a, _b, _c;
                    Runtime.SemanticElements.resetVirtualizedMutations();
                    while ((_a = this.semanticsRoot) === null || _a === void 0 ? void 0 : _a.firstChild) {
                        this.semanticsRoot.removeChild(this.semanticsRoot.firstChild);
                    }
                    (_b = this.focusSentinelStart) === null || _b === void 0 ? void 0 : _b.remove();
                    (_c = this.focusSentinelEnd) === null || _c === void 0 ? void 0 : _c.remove();
                    this.focusSentinelStart = null;
                    this.focusSentinelEnd = null;
                    this.isDepartingFocus = false;
                    Runtime.LiveRegion.teardown();
                    if (!this.autoEnableAccessibility && !Accessibility.isEnableAccessibilityButtonActive()) {
                        Accessibility.addEnableAccessibilityButton();
                    }
                }
                /**
                 * Returns true if the "Enable Accessibility" button is still in the DOM
                 * (i.e. accessibility has not yet been activated by the user).
                 */
                static isEnableAccessibilityButtonActive() {
                    return document.getElementById("uno-enable-accessibility") !== null;
                }
                static onEnableAccessibilityButtonClicked(evt) {
                    this.containerElement.removeChild(this.enableAccessibilityButton);
                    // In MT the managed side enables later; the live regions are set up now so the announcement is not lost.
                    // A failed enable is rolled back through resetSemanticsRoot(), which removes them and puts the button back.
                    Runtime.LiveRegion.initialize();
                    this.managedEnableAccessibility()
                        .then(() => {
                        if (!Accessibility.isEnableAccessibilityButtonActive()) {
                            this.announceAssertive("Accessibility enabled successfully.");
                        }
                    })
                        .catch(() => console.warn("[A11y] Couldn't enable accessibility"));
                }
                /**
                 * Focuses a semantic element by handle.
                 * If the element isn't in the DOM yet (timing issue from batched mutations),
                 * retries once after a requestAnimationFrame. This handles the case where
                 * C# fires focus synchronously but the JS DOM mutation hasn't been flushed yet.
                 */
                static focusSemanticElement(handle) {
                    // XAML owns scrolling: a browser scroll of a semantic scroller would be fed back
                    // into the ScrollViewer through the scroll listener.
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        Accessibility.focusNodeFromManaged(element);
                    }
                    else {
                        // Element might not be in DOM yet due to batched/deferred mutations.
                        // Retry once after the next animation frame.
                        requestAnimationFrame(() => {
                            const retryElement = Accessibility.getSemanticElementByHandle(handle);
                            if (retryElement) {
                                Accessibility.focusNodeFromManaged(retryElement);
                            }
                            else {
                                Accessibility.debugWarn(`[A11y] TS focusSemanticElement: element NOT FOUND handle=${handle} (after retry)`);
                            }
                        });
                    }
                }
                static focusNodeFromManaged(element) {
                    Accessibility.isFocusingFromManaged = true;
                    try {
                        // Moving to a TextBox's semantic input blurs its native input; reported, that blur would unfocus the TextBox.
                        Runtime.BrowserInvisibleTextBoxViewExtension.runSuppressingBlur(() => Accessibility.focusNode(element));
                    }
                    finally {
                        Accessibility.isFocusingFromManaged = false;
                    }
                }
                /**
                 * Focuses a semantic node. A node made of focusable parts (a split button) keeps focus on the part
                 * that has it, or delegates it to its focus target part.
                 */
                static focusNode(element, preventScroll = true) {
                    var _a;
                    if (element.dataset.unoFocusDelegate === 'true') {
                        if (!element.contains(document.activeElement)) {
                            (_a = Runtime.SemanticElements.getSplitButtonFocusTarget(element)) === null || _a === void 0 ? void 0 : _a.focus({ preventScroll });
                        }
                        return;
                    }
                    element.focus({ preventScroll });
                }
                /**
                 * Blurs a semantic element.
                 */
                static blurSemanticElement(handle) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        element.blur();
                    }
                }
                static installFocusSentinels() {
                    if (!this.focusSentinelStart) {
                        this.focusSentinelStart = Accessibility.createFocusSentinel("uno-focus-sentinel-start", true);
                    }
                    if (!this.focusSentinelEnd) {
                        this.focusSentinelEnd = Accessibility.createFocusSentinel("uno-focus-sentinel-end", false);
                    }
                    document.body.insertBefore(this.focusSentinelStart, document.body.firstChild);
                    document.body.appendChild(this.focusSentinelEnd);
                }
                static createFocusSentinel(id, isStart) {
                    const sentinel = document.createElement("div");
                    sentinel.id = id;
                    sentinel.tabIndex = 0;
                    sentinel.setAttribute("aria-hidden", "true");
                    sentinel.style.position = "fixed";
                    sentinel.style.width = "1px";
                    sentinel.style.height = "1px";
                    sentinel.style.padding = "0";
                    sentinel.style.margin = "-1px";
                    sentinel.style.overflow = "hidden";
                    sentinel.style.opacity = "0";
                    sentinel.style.pointerEvents = "none";
                    sentinel.style.top = "0";
                    sentinel.style.left = "0";
                    sentinel.addEventListener("focus", () => {
                        if (this.isDepartingFocus) {
                            return;
                        }
                        // Defer: browsers revert focus changes made synchronously inside a focus handler.
                        setTimeout(() => {
                            if (this.managedOnSentinelFocus) {
                                this.managedOnSentinelFocus(isStart);
                            }
                        }, 0);
                    });
                    return sentinel;
                }
                static focusDepartureSentinel(isForward) {
                    const sentinel = isForward ? this.focusSentinelEnd : this.focusSentinelStart;
                    if (!sentinel) {
                        return;
                    }
                    this.isDepartingFocus = true;
                    sentinel.focus();
                    setTimeout(() => { this.isDepartingFocus = false; }, 0);
                }
                static removeFocusSentinels() {
                    var _a, _b;
                    (_a = this.focusSentinelStart) === null || _a === void 0 ? void 0 : _a.remove();
                    (_b = this.focusSentinelEnd) === null || _b === void 0 ? void 0 : _b.remove();
                    this.focusSentinelStart = null;
                    this.focusSentinelEnd = null;
                }
                /**
                 * Updates roving tabindex within an ARIA widget group.
                 * Sets tabindex="0" on the active element and tabindex="-1" on
                 * other members of the same group. Only affects elements that
                 * belong to the same ARIA group (e.g., radio buttons sharing the
                 * same 'name' attribute), NOT all siblings.
                 *
                 * If groupHandle is 0, infers the group from the active element's
                 * 'name' attribute (radio buttons) or 'role' (tablist children).
                 * If no group can be inferred, does nothing — general focus
                 * management should not strip tabindex from unrelated elements.
                 */
                static updateRovingTabindex(groupHandle, activeHandle) {
                    const activeElement = Accessibility.getSemanticElementByHandle(activeHandle);
                    if (!activeElement) {
                        return;
                    }
                    // A node made of focusable parts (a split button) is not a group member and never a tab stop itself.
                    if (activeElement.dataset.unoFocusDelegate === 'true') {
                        return;
                    }
                    // Promote the active element to the single tab stop (tabindex="0").
                    // Sibling group members are demoted to tabindex="-1" below.
                    activeElement.tabIndex = 0;
                    // Determine the group scope. Only radio buttons (sharing the
                    // same 'name') and tab-role children of a tablist are grouped.
                    const parent = activeElement.parentElement;
                    if (!parent) {
                        return;
                    }
                    let groupSelector = null;
                    if (activeElement instanceof HTMLInputElement &&
                        activeElement.type === 'radio' &&
                        activeElement.name) {
                        // Radio group: only affect radios with the same name
                        groupSelector = `input[type="radio"][name="${activeElement.name}"]`;
                    }
                    else if (activeElement.getAttribute('role') === 'tab' &&
                        parent.getAttribute('role') === 'tablist') {
                        // Tablist group: only affect tab-role children
                        groupSelector = '[role="tab"]';
                    }
                    else if (activeElement.getAttribute('role') === 'option' &&
                        parent.getAttribute('role') === 'listbox') {
                        // Listbox group: only affect option-role children
                        groupSelector = '[role="option"]';
                    }
                    else if (activeElement.getAttribute('role') === 'menuitem' &&
                        parent.getAttribute('role') === 'menu') {
                        // Menu group: only affect menuitem-role children
                        groupSelector = '[role="menuitem"]';
                    }
                    else if (activeElement.getAttribute('role') === 'treeitem') {
                        // Tree group: affect treeitem-role siblings at same level
                        groupSelector = '[role="treeitem"]';
                    }
                    if (!groupSelector) {
                        // No recognized ARIA group — do not touch sibling tabindexes.
                        // General focus management relies on natural tab order.
                        return;
                    }
                    // Only modify tabindex on elements within the same group
                    const groupMembers = parent.querySelectorAll(groupSelector);
                    groupMembers.forEach((member) => {
                        if (member !== activeElement && member.tabIndex === 0) {
                            member.tabIndex = -1;
                        }
                    });
                }
                static addRootElementToSemanticsRoot(rootHandle, width, height, x, y, isFocusable) {
                    Accessibility.debugLog(`[A11y] addRootElementToSemanticsRoot: handle=${rootHandle} size=${width}x${height} pos=(${x},${y}) focusable=${isFocusable}`);
                    let element = Accessibility.createSemanticElement(x, y, width, height, rootHandle, isFocusable);
                    this.semanticsRoot.appendChild(element);
                }
                static addSemanticElement(parentHandle, handle, index, width, height, x, y, role, ariaLabel, isFocusable, ariaChecked, isVisible, horizontallyScrollable, verticallyScrollable, temporary, xamlAutomationId) {
                    // Remove any pre-existing element with this handle to prevent duplicates
                    const existing = document.getElementById(`uno-semantics-${handle}`);
                    if (existing) {
                        existing.remove();
                    }
                    let parent = Accessibility.getSemanticElementByHandle(parentHandle);
                    if (!parent) {
                        // Fall back to the semantics root instead of failing.
                        // This matches the behavior of the SemanticElements factory path
                        // and ensures elements still appear in the accessibility tree
                        // even when their semantic parent was pruned.
                        Accessibility.debugWarn(`[A11y] addSemanticElement: PARENT NOT FOUND — handle=${handle} parentHandle=${parentHandle} controlType='${temporary}' role='${role}' label='${ariaLabel}'. Falling back to semanticsRoot.`);
                        parent = this.semanticsRoot;
                        if (!parent) {
                            Accessibility.debugWarn(`[A11y] addSemanticElement: semanticsRoot also null. Element will NOT appear in semantic tree.`);
                            return false;
                        }
                    }
                    Accessibility.debugLog(`[A11y] addSemanticElement: handle=${handle} parentHandle=${parentHandle} controlType='${temporary}' role='${role}' label='${ariaLabel}' size=${width}x${height} pos=(${x},${y}) focusable=${isFocusable} visible=${isVisible}`);
                    let element = Accessibility.createSemanticElement(x, y, width, height, handle, isFocusable);
                    element.setAttribute('ElementType', temporary);
                    if (!isVisible) {
                        element.hidden = true;
                    }
                    if (role) {
                        element.setAttribute("role", role);
                    }
                    if (ariaChecked) {
                        element.setAttribute("aria-checked", ariaChecked);
                    }
                    // ariaLabel is the *aria-label* source (peer-resolved Name / AutomationProperties.Name)
                    // and is intentionally NOT the AutomationId — keeping the parameter named for what it
                    // becomes guards against a future regression where AutomationId leaks back into the
                    // accessible name. xamlAutomationId below is the test/dev identifier and never an AT name.
                    if (ariaLabel && ariaLabel.trim().length > 0) {
                        element.setAttribute("aria-label", ariaLabel.trim());
                    }
                    if (xamlAutomationId && xamlAutomationId.trim().length > 0) {
                        element.setAttribute("xamlautomationid", xamlAutomationId);
                    }
                    if (horizontallyScrollable) {
                        element.style.overflowX = "scroll";
                    }
                    if (verticallyScrollable) {
                        element.style.overflowY = "scroll";
                    }
                    if (index != null && index < parent.childElementCount) {
                        parent.insertBefore(element, parent.children[index]);
                    }
                    else {
                        parent.appendChild(element);
                    }
                    return true;
                }
                static removeSemanticElement(parentHandle, childHandle) {
                    const child = Accessibility.getSemanticElementByHandle(childHandle);
                    if (!child) {
                        Accessibility.debugWarn(`[A11y] removeSemanticElement: child handle=${childHandle} not found in DOM (parent=${parentHandle})`);
                        return;
                    }
                    Accessibility.debugLog(`[A11y] removeSemanticElement: parent=${parentHandle} child=${childHandle}`);
                    // Use child.remove() instead of parent.removeChild(child) to handle
                    // cases where the child's actual DOM parent differs from the semantic parent
                    // (e.g., after re-parenting or when duplicate IDs existed previously).
                    if (Runtime.SemanticElements.composingHandle !== 0) {
                        // A removed input gets no compositionend.
                        const composing = Accessibility.getSemanticElementByHandle(Runtime.SemanticElements.composingHandle);
                        if (!composing || child.contains(composing)) {
                            Runtime.SemanticElements.composingHandle = 0;
                        }
                    }
                    Runtime.SemanticElements.clearActiveDescendantTo(child);
                    child.remove();
                    Runtime.SemanticElements.schedulePruneDetachedActiveDescendantOwners();
                }
                static updateIsFocusable(handle, isFocusable) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        Accessibility.debugLog(`[A11y] TS updateIsFocusable: handle=${handle} focusable=${isFocusable}`);
                        if (element.dataset.unoFocusDelegate === 'true') {
                            // The group itself is never a tab stop; remember the request so re-enabling honors it.
                            element.dataset.unoFocusable = String(isFocusable);
                            Runtime.SemanticElements.refreshSplitButtonState(element);
                        }
                        else {
                            Accessibility.updateElementFocusability(element, isFocusable);
                        }
                    }
                    // Silently skip if element doesn't exist in the semantic DOM.
                    // Many controls get IsFocusable updates but aren't in the semantic
                    // tree (pruned as non-semantic). This is expected.
                }
                static setXamlAutomationId(handle, automationId) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        // Mirror updateAriaLabel/setAriaStringAttribute: normalize on write by setting the
                        // trimmed value (and removing the attribute when empty) so live-sync matches the
                        // creation-time path and we never persist leading/trailing whitespace.
                        const trimmed = automationId ? automationId.trim() : "";
                        if (trimmed.length > 0) {
                            element.setAttribute("xamlautomationid", trimmed);
                        }
                        else {
                            element.removeAttribute("xamlautomationid");
                        }
                    }
                }
                static updateAriaLabel(handle, automationId) {
                    Accessibility.debugLog(`[A11y] TS updateAriaLabel: handle=${handle} label='${automationId}'`);
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element && element.dataset.unoStandaloneText === "true") {
                        // Standalone text is named by its content, and a paragraph prohibits aria-label.
                        element.textContent = automationId;
                    }
                    else if (element) {
                        // Omit an empty/whitespace aria-label rather than emitting aria-label="" (which screen
                        // readers announce as "blank"); a nameless control must carry no aria-label attribute.
                        // Write the TRIMMED value so live-sync matches the creation-time path
                        // (setAriaStringAttribute) and never persists leading/trailing whitespace.
                        const trimmed = automationId ? automationId.trim() : "";
                        // WA-04: aria-labelledby takes ARIA precedence over aria-label. Never set a competing
                        // aria-label when the element is already named by aria-labelledby (order-independent
                        // with the aria-label removal in updateAriaLabelledBy) — this covers the case where a
                        // late live-update re-applies the name after the labelledby drain.
                        if (trimmed.length > 0 && !element.hasAttribute("aria-labelledby")) {
                            element.setAttribute("aria-label", trimmed);
                        }
                        else {
                            element.removeAttribute("aria-label");
                        }
                    }
                }
                /**
                 * Updates aria-description on a semantic element.
                 * VoiceOver reads this as secondary context after the name.
                 * Falls back to title attribute for broader browser compatibility.
                 */
                static updateAriaDescription(handle, description) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        // Use aria-description (modern) with title fallback (wider support)
                        element.setAttribute("aria-description", description);
                        element.title = description;
                    }
                }
                /**
                 * Updates the ARIA landmark role on a semantic element.
                 * VoiceOver rotor uses landmarks (main, navigation, search, etc.) for quick navigation.
                 */
                static updateLandmarkRole(handle, role) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        if (role) {
                            element.setAttribute("role", role);
                        }
                        else {
                            element.removeAttribute("role");
                        }
                    }
                }
                /**
                 * Updates aria-roledescription on a semantic element.
                 * Provides a human-readable description of the role for VoiceOver.
                 */
                static updateAriaRoleDescription(handle, roleDescription) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        if (roleDescription) {
                            element.setAttribute("aria-roledescription", roleDescription);
                        }
                        else {
                            element.removeAttribute("aria-roledescription");
                        }
                    }
                }
                static updateAriaLevel(handle, level) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        if (level > 0) {
                            element.setAttribute("aria-level", String(level));
                        }
                        else {
                            element.removeAttribute("aria-level");
                        }
                    }
                }
                static updatePositionInSet(handle, positionInSet, sizeOfSet) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        element.setAttribute("aria-posinset", String(positionInSet));
                        element.setAttribute("aria-setsize", String(sizeOfSet));
                    }
                }
                /**
                 * Updates aria-required on a semantic element.
                 * Screen readers announce the field as "required".
                 */
                static updateAriaRequired(handle, required) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        if (required) {
                            element.setAttribute("aria-required", "true");
                            // Also set the native required attribute for input elements
                            if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
                                element.required = true;
                            }
                        }
                        else {
                            element.removeAttribute("aria-required");
                            if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
                                element.required = false;
                            }
                        }
                    }
                }
                /**
                 * Updates aria-invalid on a semantic element.
                 * Screen readers announce the field as "invalid" when its value fails form validation.
                 */
                static updateAriaInvalid(handle, invalid) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        if (invalid) {
                            element.setAttribute("aria-invalid", "true");
                        }
                        else {
                            element.removeAttribute("aria-invalid");
                        }
                    }
                }
                /**
                 * Updates aria-pressed on a toggle button semantic element.
                 */
                static updateAriaPressed(handle, pressed) {
                    var _a;
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        ((_a = Runtime.SemanticElements.getSplitButtonPart(element, 'primary')) !== null && _a !== void 0 ? _a : element).setAttribute("aria-pressed", pressed);
                    }
                }
                /**
                 * Updates aria-keyshortcuts on a semantic element.
                 * Screen readers announce the formatted shortcut (e.g. "Ctrl+S") alongside the name.
                 */
                static updateAriaKeyShortcuts(handle, keyShortcuts) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        if (keyShortcuts) {
                            element.setAttribute("aria-keyshortcuts", keyShortcuts);
                        }
                        else {
                            element.removeAttribute("aria-keyshortcuts");
                        }
                    }
                }
                /**
                 * Updates aria-haspopup on a semantic element from the C# value (FR-028).
                 * The popup kind ("listbox", "menu", "dialog", …) is decided in C# from the control's
                 * ExpandCollapse pattern / control type, never hardcoded in TS.
                 */
                static updateAriaHasPopup(handle, hasPopup) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        // Mirror the omit-when-empty contract: aria-haspopup=" " is a malformed token
                        // that AT either rejects or treats as "true"; both are wrong. Trim and omit.
                        const trimmed = hasPopup ? hasPopup.trim() : "";
                        if (trimmed.length > 0) {
                            element.setAttribute("aria-haspopup", trimmed);
                        }
                        else {
                            element.removeAttribute("aria-haspopup");
                        }
                    }
                }
                /**
                 * Updates the HTML accesskey attribute on a semantic element (FR-028).
                 * Sourced from AutomationProperties.AccessKey (a mnemonic, e.g. "F"). This is distinct
                 * from aria-keyshortcuts (the AcceleratorKey activation shortcut).
                 */
                static setAccessKey(handle, accessKey) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        // Mirror the omit-when-empty contract used by updateAriaLabel / setXamlAutomationId:
                        // whitespace-only values would emit accesskey=" ", which is meaningless to AT and
                        // can interfere with browser shortcut handling.
                        const trimmed = accessKey ? accessKey.trim() : "";
                        if (trimmed.length > 0) {
                            element.setAttribute("accesskey", trimmed);
                        }
                        else {
                            element.removeAttribute("accesskey");
                        }
                    }
                }
                /**
                 * Updates aria-modal on a semantic element.
                 * Used for dialogs that should scope screen reader announcements.
                 */
                static updateAriaModal(handle, modal) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        if (modal) {
                            element.setAttribute("aria-modal", "true");
                        }
                        else {
                            element.removeAttribute("aria-modal");
                        }
                    }
                }
                /**
                 * Updates aria-busy on a semantic element.
                 * Mapped from AutomationProperties.ItemStatus when the status indicates the
                 * element is busy/loading, so screen readers suppress reading transient content.
                 */
                static updateAriaBusy(handle, busy) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        if (busy) {
                            element.setAttribute("aria-busy", "true");
                        }
                        else {
                            element.removeAttribute("aria-busy");
                        }
                    }
                }
                /**
                 * Updates the lang attribute on a semantic element.
                 * Mapped from AutomationProperties.Culture so screen readers pronounce the
                 * content using the correct locale.
                 */
                static updateLang(handle, lang) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        // Mirror the omit-when-empty contract: lang=" " is invalid per the HTML/BCP-47
                        // language-tag grammar and would make AT fall back unpredictably. Trim and omit.
                        const trimmed = lang ? lang.trim() : "";
                        if (trimmed.length > 0) {
                            element.setAttribute("lang", trimmed);
                        }
                        else {
                            element.removeAttribute("lang");
                        }
                    }
                }
                /**
                 * Updates aria-live on a semantic element for live region announcements.
                 * Screen readers monitor elements with aria-live for content changes.
                 */
                static updateAriaLive(handle, ariaLive) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        // aria-atomic is intentionally NOT forced here (FR-028). Defaulting every live
                        // region to aria-atomic="true" makes screen readers re-announce the entire region
                        // on any change; the browser default (false — announce only changed nodes) is
                        // correct for the common status/log case. A region whose WinUI semantics require
                        // atomic announcement must opt in explicitly elsewhere.
                        if (ariaLive) {
                            element.setAttribute("aria-live", ariaLive);
                        }
                        else {
                            element.removeAttribute("aria-live");
                        }
                    }
                }
                /**
                 * True when browser focus is on the semantic element or inside it.
                 */
                static isSemanticElementFocused(handle) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    const active = document.activeElement;
                    return !!element && !!active && (element === active || element.contains(active));
                }
                /**
                 * True when the focused semantic text input has an IME composition in progress.
                 */
                static isSemanticElementComposing(handle) {
                    return Runtime.SemanticElements.composingHandle === handle
                        && Accessibility.getSemanticElementByHandle(handle) === document.activeElement;
                }
                /**
                 * Moves a semantic element before a sibling, keeping DOM reading order aligned with the visual tree.
                 */
                static moveSemanticElementBefore(handle, anchorHandle) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    const anchor = Accessibility.getSemanticElementByHandle(anchorHandle);
                    if (element && anchor && element !== anchor && anchor.parentElement && element.parentElement === anchor.parentElement) {
                        anchor.parentElement.insertBefore(element, anchor);
                    }
                }
                /**
                 * Updates aria-describedby on a semantic element.
                 * References other semantic elements by their IDs (space-separated).
                 */
                /**
                 * Updates aria-labelledby on a semantic element.
                 * References the labeling element by its DOM ID.
                 */
                static updateAriaLabelledBy(handle, idList) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        if (idList) {
                            element.setAttribute("aria-labelledby", idList);
                            // WA-04: aria-labelledby takes ARIA precedence over aria-label. Remove any competing
                            // aria-label so the element is not named twice — this also handles the two-phase
                            // build where aria-label was applied before the labeller's semantic node existed.
                            element.removeAttribute("aria-label");
                        }
                        else {
                            element.removeAttribute("aria-labelledby");
                        }
                    }
                }
                static updateAriaDescribedBy(handle, idList) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        if (idList) {
                            element.setAttribute("aria-describedby", idList);
                        }
                        else {
                            element.removeAttribute("aria-describedby");
                        }
                    }
                }
                /**
                 * Updates aria-controls on a semantic element.
                 * References other semantic elements by their IDs (space-separated).
                 */
                static updateAriaControls(handle, idList) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        if (idList) {
                            element.setAttribute("aria-controls", idList);
                        }
                        else {
                            element.removeAttribute("aria-controls");
                        }
                    }
                }
                /**
                 * Updates aria-flowto on a semantic element.
                 * Defines the next element(s) in an alternative reading order.
                 */
                static updateAriaFlowTo(handle, idList) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        if (idList) {
                            element.setAttribute("aria-flowto", idList);
                        }
                        else {
                            element.removeAttribute("aria-flowto");
                        }
                    }
                }
                static updateAriaChecked(handle, ariaChecked) {
                    Accessibility.debugLog(`[A11y] TS updateAriaChecked: handle=${handle} checked=${ariaChecked}`);
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        element.setAttribute("aria-checked", ariaChecked);
                        // Also update native checkbox/radio checked property if applicable
                        if (element instanceof HTMLInputElement &&
                            (element.type === 'checkbox' || element.type === 'radio')) {
                            if (ariaChecked === 'true') {
                                element.checked = true;
                                element.indeterminate = false;
                            }
                            else if (ariaChecked === 'mixed') {
                                element.indeterminate = true;
                            }
                            else {
                                element.checked = false;
                                element.indeterminate = false;
                            }
                        }
                    }
                }
                static updateNativeScrollOffsets(handle, horizontalOffset, verticalOffset, extentWidth, extentHeight, horizontallyScrollable, verticallyScrollable) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (!element) {
                        Accessibility.debugLog(`[A11y] TS updateNativeScrollOffsets: no element for handle=${handle}`);
                        return;
                    }
                    // Each write is skipped when unchanged: a single layout pass syncs several times, and
                    // style or scroll writes force the browser to restyle or lay out.
                    let state = Accessibility.scrollPortStates.get(element);
                    if (!state) {
                        state = { extentWidth: NaN, extentHeight: NaN, overflowX: "", overflowY: "", left: NaN, top: NaN, echo: null };
                        Accessibility.scrollPortStates.set(element, state);
                        element.classList.add("uno-semantic-scroll-port");
                    }
                    // The extent must be applied first, otherwise the browser clamps the offsets
                    // and echoes the clamped values back through the scroll event.
                    if (state.extentWidth !== extentWidth) {
                        state.extentWidth = extentWidth;
                        element.style.setProperty("--uno-scroll-extent-width", `${extentWidth}px`);
                    }
                    if (state.extentHeight !== extentHeight) {
                        state.extentHeight = extentHeight;
                        element.style.setProperty("--uno-scroll-extent-height", `${extentHeight}px`);
                    }
                    // Stays a scroll container (hidden, not visible) so the offsets can still be applied.
                    const overflowX = horizontallyScrollable ? "scroll" : "hidden";
                    if (state.overflowX !== overflowX) {
                        state.overflowX = overflowX;
                        element.style.overflowX = overflowX;
                    }
                    const overflowY = verticallyScrollable ? "scroll" : "hidden";
                    if (state.overflowY !== overflowY) {
                        state.overflowY = overflowY;
                        element.style.overflowY = overflowY;
                    }
                    if (state.left !== horizontalOffset || state.top !== verticalOffset) {
                        state.left = horizontalOffset;
                        state.top = verticalOffset;
                        element.scrollLeft = horizontalOffset;
                        element.scrollTop = verticalOffset;
                        // The browser rounds the offsets; layout is already up to date after the writes, so reading is cheap.
                        state.echo = { left: element.scrollLeft, top: element.scrollTop };
                    }
                }
                static hideSemanticElement(handle) {
                    Accessibility.debugLog(`[A11y] TS hideSemanticElement: handle=${handle}`);
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        element.hidden = true;
                    }
                }
                static updateSemanticElementPositioning(handle, width, height, x, y) {
                    const element = Accessibility.getSemanticElementByHandle(handle);
                    if (element) {
                        element.hidden = false;
                        element.style.left = `${x}px`;
                        element.style.top = `${y}px`;
                        element.style.width = `${width}px`;
                        element.style.height = `${height}px`;
                        if (element.dataset.unoFocusDelegate === 'true') {
                            Runtime.SemanticElements.layoutSplitButtonParts(element);
                        }
                    }
                }
                /**
                 * Updates the debug overlay panel with performance metrics and subsystem state.
                 * Called from C# AccessibilityDebugger when debug mode is enabled.
                 */
                static updateDebugOverlay(avgFrameOverheadMs, totalFrames, modalState) {
                    var _a;
                    if (!this.debugModeEnabled) {
                        if (this.debugOverlayElement) {
                            this.debugOverlayElement.remove();
                            this.debugOverlayElement = null;
                        }
                        return;
                    }
                    if (!this.debugOverlayElement) {
                        this.debugOverlayElement = document.createElement("div");
                        this.debugOverlayElement.id = "uno-a11y-debug-overlay";
                        this.debugOverlayElement.style.cssText =
                            "position:fixed;top:10px;right:10px;background:rgba(0,0,0,0.85);color:#0f0;" +
                                "font:12px monospace;padding:10px;border-radius:4px;z-index:99999;" +
                                "pointer-events:none;max-width:350px;";
                        document.body.appendChild(this.debugOverlayElement);
                    }
                    // Count semantic elements
                    const semanticCount = this.semanticsRoot
                        ? this.semanticsRoot.querySelectorAll("[id^='uno-semantics-']").length
                        : 0;
                    // Count virtualized containers
                    const virtualizedContainers = this.semanticsRoot
                        ? this.semanticsRoot.querySelectorAll("[role='listbox'], [role='grid']").length
                        : 0;
                    // Get active element info
                    const activeEl = document.activeElement;
                    const focusInfo = activeEl && ((_a = activeEl.id) === null || _a === void 0 ? void 0 : _a.startsWith("uno-semantics-"))
                        ? activeEl.id.replace("uno-semantics-", "")
                        : "none";
                    this.debugOverlayElement.innerHTML =
                        `<b>A11y Debug</b><br>` +
                            `Elements: ${semanticCount}<br>` +
                            `Avg frame: ${avgFrameOverheadMs.toFixed(2)}ms (${totalFrames} frames)<br>` +
                            `Virtualized containers: ${virtualizedContainers}<br>` +
                            `Focus: ${focusInfo}<br>` +
                            `Modal: ${modalState}`;
                }
            }
            Accessibility.debugModeEnabled = false;
            // Last geometry applied to each semantic scroll port, and the position its pending managed sync settled at.
            Accessibility.scrollPortStates = new WeakMap();
            Accessibility.focusSentinelStart = null;
            Accessibility.focusSentinelEnd = null;
            Accessibility.isDepartingFocus = false;
            Accessibility.isFocusingFromManaged = false;
            // FeatureConfiguration.AutomationPeer.AutoEnableAccessibility, read once: in MT the managed read is asynchronous.
            Accessibility.autoEnableAccessibility = false;
            Accessibility.debugOverlayElement = null;
            Runtime.Accessibility = Accessibility;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Windows;
(function (Windows) {
    var ApplicationModel;
    (function (ApplicationModel) {
        var DataTransfer;
        (function (DataTransfer) {
            var DragDrop;
            (function (DragDrop) {
                var Core;
                (function (Core) {
                    class BrowserDragDropExtension {
                        static async init() {
                            const exports = await globalThis.Module.getAssemblyExports("Uno.UI.Runtime.WebAssembly.Browser");
                            if (globalThis.Uno.UI.Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                                BrowserDragDropExtension._dispatchDropEventMethod = exports.Uno.UI.Runtime.BrowserDragDropExtension.OnNativeDropEventAsync;
                            }
                            else {
                                BrowserDragDropExtension._dispatchDropEventMethod = exports.Uno.UI.Runtime.BrowserDragDropExtension.OnNativeDropEvent;
                            }
                            // Events fired on the drop target
                            // Note: dragenter and dragover events will enable drop on the app
                            document.addEventListener("dragenter", BrowserDragDropExtension.onDragDropEvent);
                            document.addEventListener("dragover", BrowserDragDropExtension.onDragDropEvent);
                            document.addEventListener("dragleave", BrowserDragDropExtension.onDragDropEvent); // Seems to be raised also on drop?
                            document.addEventListener("drop", BrowserDragDropExtension.onDragDropEvent);
                            // #18854: Prevent the browser default selection drag preview.
                            document.addEventListener('dragstart', e => e.preventDefault());
                        }
                        static onDragDropEvent(evt) {
                            var _a;
                            if (evt.type == "dragleave"
                                && evt.clientX > 0
                                && evt.clientX < document.documentElement.clientWidth
                                && evt.clientY > 0
                                && evt.clientY < document.documentElement.clientHeight) {
                                // We ignore all dragleave events if the pointer is still over the window.
                                // This is to mute bubbling of drag leave when crossing boundaries of any elements on the app.
                                return;
                            }
                            // We use the dataItems only for enter, no needs to copy them every time!
                            let dataItems = "";
                            let allowedOperations = "";
                            if (evt.type == "dragenter") {
                                if (BrowserDragDropExtension._pendingDropId > 0) {
                                    // For the same reason as above, we ignore all dragenter if there is already a pending active drop
                                    return;
                                }
                                BrowserDragDropExtension._pendingDropId = ++BrowserDragDropExtension._nextDropId;
                                const items = new Array();
                                for (let itemId = 0; itemId < evt.dataTransfer.items.length; itemId++) {
                                    const item = evt.dataTransfer.items[itemId];
                                    items.push({ id: itemId, kind: item.kind, type: item.type });
                                }
                                dataItems = JSON.stringify(items);
                                allowedOperations = evt.dataTransfer.effectAllowed;
                            }
                            else if (evt.type == "drop") {
                                // Make sure to get **ALL** items content **before** returning from drop
                                // (data.items and each instance of item will be cleared)
                                BrowserDragDropExtension._idToContent.set(BrowserDragDropExtension._pendingDropId, BrowserDragDropExtension.beginRetrieveItems(evt.dataTransfer));
                            }
                            try {
                                const acceptedOperation = BrowserDragDropExtension._dispatchDropEventMethod(evt.type, allowedOperations, evt.dataTransfer.dropEffect, dataItems, evt.timeStamp, evt.clientX, evt.clientY, BrowserDragDropExtension._pendingDropId, evt.buttons, evt.shiftKey, evt.ctrlKey, evt.altKey);
                                if (globalThis.Uno.UI.Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                                    evt.dataTransfer.dropEffect = (_a = BrowserDragDropExtension._lastAcceptedOperation) !== null && _a !== void 0 ? _a : "none";
                                    const dropId = BrowserDragDropExtension._pendingDropId;
                                    acceptedOperation.then((operation) => {
                                        if (BrowserDragDropExtension._pendingDropId === dropId) {
                                            BrowserDragDropExtension._lastAcceptedOperation = operation;
                                        }
                                    }).catch(() => console.warn("[DragDrop] Couldn't dispatch the drop event"));
                                }
                                else {
                                    evt.dataTransfer.dropEffect = acceptedOperation;
                                }
                            }
                            finally {
                                // No matter if the managed code handled the event, we want to prevent the default behavior (like opening a drop link)
                                evt.preventDefault();
                                if (evt.type == "dragleave" || evt.type == "drop") {
                                    BrowserDragDropExtension._pendingDropId = 0;
                                    BrowserDragDropExtension._lastAcceptedOperation = undefined;
                                }
                            }
                        }
                        static beginRetrieveItems(data) {
                            const promises = [];
                            for (let i = 0; i < data.items.length; i++) {
                                if (data.items[i].kind == "string") {
                                    promises.push(BrowserDragDropExtension.getText(data.items[i]));
                                }
                                else {
                                    promises.push(BrowserDragDropExtension.getAsFile(data.items[i]));
                                }
                            }
                            return promises;
                        }
                        static retrieveText(pendingDropId, itemId) {
                            const data = BrowserDragDropExtension._idToContent.get(pendingDropId);
                            if (!data) {
                                throw new Error(`retrieveFiles failed to find pending drag and drop data for id ${pendingDropId}.`);
                            }
                            return data[itemId];
                        }
                        static async retrieveFiles(pendingDropId, itemIds) {
                            const data = BrowserDragDropExtension._idToContent.get(pendingDropId);
                            if (!data) {
                                throw new Error(`retrieveFiles failed to find pending drag and drop data for id ${pendingDropId}.`);
                            }
                            const selected = Array.from(itemIds).map(i => data[i]);
                            const fileHandles = await Promise.all(selected);
                            const infos = Uno.Storage.NativeStorageItem.getInfos(...fileHandles);
                            return JSON.stringify(infos);
                        }
                        static removeId(id) {
                            BrowserDragDropExtension._idToContent.delete(id);
                        }
                        static async getAsFile(item) {
                            if (item.getAsFileSystemHandle) {
                                return await item.getAsFileSystemHandle();
                            }
                            else {
                                return item.getAsFile();
                            }
                        }
                        static getText(item) {
                            return new Promise((resolve, reject) => {
                                const timeout = setTimeout(() => reject("Timeout: for security reason, you cannot access data before drop."), 15000);
                                item.getAsString(str => {
                                    clearTimeout(timeout);
                                    resolve(str);
                                });
                            });
                        }
                    }
                    BrowserDragDropExtension._nextDropId = 0;
                    BrowserDragDropExtension._idToContent = new Map();
                    Core.BrowserDragDropExtension = BrowserDragDropExtension;
                })(Core = DragDrop.Core || (DragDrop.Core = {}));
            })(DragDrop = DataTransfer.DragDrop || (DataTransfer.DragDrop = {}));
        })(DataTransfer = ApplicationModel.DataTransfer || (ApplicationModel.DataTransfer = {}));
    })(ApplicationModel = Windows.ApplicationModel || (Windows.ApplicationModel = {}));
})(Windows || (Windows = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            var _a, _b;
            class BrowserInputHelper {
                static setBrowserZoomEnabled(enabled) {
                    BrowserInputHelper.isBrowserZoomEnabled = enabled;
                }
                static async lockKeys(keyCodes) {
                    if (!BrowserInputHelper.isKeyboardLockSupported()) {
                        throw new Error("Keyboard lock is not supported by this browser.");
                    }
                    const kb = navigator.keyboard;
                    await kb.lock(keyCodes.length > 0 ? keyCodes : undefined);
                }
                static isKeyboardLockSupported() {
                    const kb = navigator.keyboard;
                    return !!kb && typeof kb.lock === "function" && typeof kb.unlock === "function";
                }
                static unlockKeys() {
                    var _a;
                    (_a = navigator.keyboard) === null || _a === void 0 ? void 0 : _a.unlock();
                }
            }
            // Read by BrowserPointerInputSource.onPointerEventReceived
            BrowserInputHelper.isBrowserZoomEnabled = true;
            // iPadOS 13+ reports itself as a Mac, so touch support is what tells it apart from macOS Safari.
            BrowserInputHelper.isIOS = /iP(ad|hone|od)/.test((_a = navigator === null || navigator === void 0 ? void 0 : navigator.platform) !== null && _a !== void 0 ? _a : "")
                || ((navigator === null || navigator === void 0 ? void 0 : navigator.platform) === "MacIntel" && ((_b = navigator.maxTouchPoints) !== null && _b !== void 0 ? _b : 0) > 1);
            Runtime.BrowserInputHelper = BrowserInputHelper;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            var _a;
            class BrowserInvisibleTextBoxViewExtension {
                // iOS WebKit scrolls the page to reveal the focused editable, on focus and on every keyboard frame
                // change. The page is position:fixed, so that scroll pans the whole canvas and shifts hit-testing by
                // the same amount. Off-screen there is nothing to reveal; the TextBox draws its own caret, selection
                // and grippers, so the input's position and size are unused there.
                // A getter, so this class doesn't depend on the order the runtime scripts are emitted in.
                static get keepsInputOffscreen() {
                    return Runtime.BrowserInputHelper.isIOS;
                }
                static getNativePasteSourceLimit() {
                    BrowserInvisibleTextBoxViewExtension.initialize();
                    return BrowserInvisibleTextBoxViewExtension._exports.GetNativePasteSourceLimit();
                }
                static onNativePaste(source) {
                    BrowserInvisibleTextBoxViewExtension.initialize();
                    BrowserInvisibleTextBoxViewExtension._exports.OnNativePaste(source);
                }
                static onNativePasteAsync(source) {
                    BrowserInvisibleTextBoxViewExtension.initialize();
                    BrowserInvisibleTextBoxViewExtension.enqueue(async () => {
                        const sourceLimit = await BrowserInvisibleTextBoxViewExtension._exports.GetNativePasteSourceLimitAsync();
                        await BrowserInvisibleTextBoxViewExtension._exports.OnNativePasteAsync(source.length > sourceLimit ? source.substring(0, sourceLimit) : source);
                    });
                }
                static initialize() {
                    if (BrowserInvisibleTextBoxViewExtension._exports == undefined) {
                        const browserExports = Runtime.WebAssemblyWindowWrapper.getAssemblyExports();
                        BrowserInvisibleTextBoxViewExtension._exports = browserExports.Uno.UI.Runtime.BrowserInvisibleTextBoxViewExtension;
                        BrowserInvisibleTextBoxViewExtension._imeExports = browserExports.Uno.UI.Runtime.WasmImeTextBoxExtension;
                        BrowserInvisibleTextBoxViewExtension.installTrailingClickGuard();
                        document.onselectionchange = () => {
                            const input = document.activeElement;
                            if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
                                const restoresSelection = BrowserInvisibleTextBoxViewExtension.waitingAsyncOnSelectionChange
                                    && BrowserInvisibleTextBoxViewExtension.isAssignedValueCaret(input);
                                BrowserInvisibleTextBoxViewExtension.waitingAsyncOnSelectionChange = false;
                                if (restoresSelection) {
                                    input.setSelectionRange(BrowserInvisibleTextBoxViewExtension.nextSelectionStart, BrowserInvisibleTextBoxViewExtension.nextSelectionEnd, BrowserInvisibleTextBoxViewExtension.nextSelectionDirection);
                                    return;
                                }
                                const [start, length] = BrowserInvisibleTextBoxViewExtension.selectionOf(input);
                                if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                                    // Runs later on the UI thread; carries the write count so a notification older than a TextBox write is dropped.
                                    const generation = BrowserInvisibleTextBoxViewExtension.pushGeneration;
                                    BrowserInvisibleTextBoxViewExtension.enqueue(() => BrowserInvisibleTextBoxViewExtension._exports.OnSelectionChangedAsync(start, length, generation));
                                }
                                else {
                                    BrowserInvisibleTextBoxViewExtension._exports.OnSelectionChanged(start, length);
                                }
                            }
                        };
                    }
                }
                static enqueue(work) {
                    // catch() keeps the chain alive if one notification rejects.
                    BrowserInvisibleTextBoxViewExtension.interopQueue =
                        BrowserInvisibleTextBoxViewExtension.interopQueue.then(work).catch(() => { });
                }
                // Resolves once the UI thread has applied every queued notification, including those a notification queues.
                static async whenInteropIdle() {
                    let tail;
                    do {
                        tail = BrowserInvisibleTextBoxViewExtension.interopQueue;
                        await tail;
                    } while (tail !== BrowserInvisibleTextBoxViewExtension.interopQueue);
                }
                static selectionOf(input) {
                    const backward = input.selectionDirection == "backward";
                    const start = backward ? input.selectionEnd : input.selectionStart;
                    const length = backward ? input.selectionStart - input.selectionEnd : input.selectionEnd - input.selectionStart;
                    return [start, length];
                }
                // [pushGeneration, start, length] of the focused input (the hidden one, or the semantic one under
                // accessibility), or empty. The UI thread applies the input's notifications later than the browser
                // sends them, and may have written to the input in between.
                static getSelectionState() {
                    const input = BrowserInvisibleTextBoxViewExtension.focusedInput();
                    if (input == null) {
                        return [];
                    }
                    const [start, length] = BrowserInvisibleTextBoxViewExtension.selectionOf(input);
                    return [BrowserInvisibleTextBoxViewExtension.pushGeneration, start, length];
                }
                static focusedInput() {
                    const active = document.activeElement;
                    return active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active : null;
                }
                // Counts a write to the focused semantic input: like the hidden input's, it raises its own selectionchange.
                static countFocusedInputWrite(input) {
                    if (document.activeElement === input) {
                        BrowserInvisibleTextBoxViewExtension.pushGeneration++;
                    }
                }
                static getValue() {
                    var _a, _b, _c;
                    return (_c = (_b = ((_a = BrowserInvisibleTextBoxViewExtension.focusedInput()) !== null && _a !== void 0 ? _a : BrowserInvisibleTextBoxViewExtension.inputElement)) === null || _b === void 0 ? void 0 : _b.value) !== null && _c !== void 0 ? _c : "";
                }
                // Assigning the value moves the caret to its end, which the pending restore undoes. Chrome fires no
                // selectionchange for that, so the restore can still be pending when the user or the IME moves on.
                static isAssignedValueCaret(input) {
                    const end = input.value.length;
                    return input.value === BrowserInvisibleTextBoxViewExtension.waitingSelectionValue
                        && input.selectionStart === end
                        && input.selectionEnd === end;
                }
                // A modified deletion (Shift+Delete cuts in Chromium) keeps going through the TextBox.
                static isSoftKeyboardDeletion(ev) {
                    return ev.code === ""
                        && (ev.key === "Backspace" || ev.key === "Delete")
                        && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey;
                }
                // Neutralizes the touch-only, WebKit-internal race that dismisses the soft keyboard right
                // after a TextBox tap (see swallowNextCanvasClick). Uno already preventDefaults pointer
                // events, but per the Pointer Events spec that does NOT suppress the compatibility
                // mouse events touch browsers synthesize, so the trailing mousedown still reaches the
                // canvas and blurs #uno-input. We can't preventDefault it from the pointer path, so we
                // intercept the mouse event itself, scoped to a touch/pen tap that focused the input or landed
                // while it was focused.
                static installTrailingClickGuard() {
                    // Every new pointer gesture re-decides the flag, so only the mouse events synthesized from
                    // a tap the guard covers are ever swallowed. Also records the pointer
                    // type: the bug is exclusive to touch/pen, where the compat mousedown is deferred until
                    // after focus. With a mouse, mousedown precedes focus, so there is nothing to guard.
                    document.addEventListener("pointerdown", (ev) => {
                        var _a;
                        BrowserInvisibleTextBoxViewExtension.lastPointerType = ev.pointerType;
                        // A touch while the input already has focus (a tap that moves the caret in the focused TextBox)
                        // gets the same deferred compat mousedown, which blurs the input and dismisses the keyboard, so
                        // every other tap would close it. No focusin fires to arm the guard for that tap: arm it here.
                        // A tap that moves focus elsewhere is still honored, since managed code blurs the input itself.
                        BrowserInvisibleTextBoxViewExtension.swallowNextCanvasClick =
                            (ev.pointerType === "touch" || ev.pointerType === "pen")
                                && ((_a = document.activeElement) === null || _a === void 0 ? void 0 : _a.id) === Runtime.UnoDomIds.input;
                    }, { capture: true });
                    // focusin bubbles (unlike focus), so a single document-level listener catches the
                    // invisible input regardless of when it is (re)created.
                    document.addEventListener("focusin", (ev) => {
                        const target = ev.target;
                        if ((target === null || target === void 0 ? void 0 : target.id) === Runtime.UnoDomIds.input
                            && (BrowserInvisibleTextBoxViewExtension.lastPointerType === "touch"
                                || BrowserInvisibleTextBoxViewExtension.lastPointerType === "pen")) {
                            BrowserInvisibleTextBoxViewExtension.swallowNextCanvasClick = true;
                        }
                    }, { capture: true });
                    const swallow = (ev) => {
                        var _a;
                        if (BrowserInvisibleTextBoxViewExtension.swallowNextCanvasClick
                            && ((_a = ev.target) === null || _a === void 0 ? void 0 : _a.id) === Runtime.UnoDomIds.canvas) {
                            ev.preventDefault();
                            ev.stopImmediatePropagation();
                            BrowserInvisibleTextBoxViewExtension.swallowNextCanvasClick = false;
                        }
                    };
                    document.addEventListener("mousedown", swallow, { capture: true });
                    document.addEventListener("click", swallow, { capture: true });
                }
                static createInput(isPasswordBox, text, acceptsReturn, inputMode, enterKeyHint) {
                    BrowserInvisibleTextBoxViewExtension.acceptsReturn = acceptsReturn;
                    // A previous input may have been removed mid-composition without a compositionend;
                    // never carry that state over to a fresh element.
                    BrowserInvisibleTextBoxViewExtension.resetComposition();
                    const input = document.createElement(acceptsReturn && !isPasswordBox ? "textarea" : "input");
                    // The keydown/keyup handlers capture acceptsReturn by closure; record it so canRetarget
                    // only reuses the element when the captured behavior still matches.
                    input.__unoAcceptsReturn = acceptsReturn;
                    if (isPasswordBox) {
                        input.type = "password";
                        input.autocomplete = "password";
                    }
                    input.id = Runtime.UnoDomIds.input;
                    input.dataset.unoAcceptsReturn = acceptsReturn ? "true" : "false";
                    input.tabIndex = -1;
                    input.spellcheck = false;
                    input.style.whiteSpace = "pre-wrap";
                    input.style.position = "absolute";
                    input.style.padding = "0px";
                    input.style.opacity = "0";
                    input.style.color = "transparent";
                    input.style.background = "transparent";
                    input.style.caretColor = "transparent";
                    input.style.outline = "none";
                    input.style.border = "none";
                    input.style.resize = "none";
                    input.style.textShadow = "none";
                    input.style.overflow = "hidden";
                    input.style.pointerEvents = "none";
                    input.style.zIndex = "99";
                    // Placed before focus() so WebKit never sees an on-screen rect to reveal. Only top goes off-screen:
                    // a negative left would be scrollable overflow in a right-to-left document.
                    input.style.top = BrowserInvisibleTextBoxViewExtension.keepsInputOffscreen ? BrowserInvisibleTextBoxViewExtension.offscreenTop : "0px";
                    input.style.left = "0px";
                    input.value = text;
                    BrowserInvisibleTextBoxViewExtension.pushGeneration++;
                    input.setAttribute("inputmode", inputMode);
                    input.setAttribute("enterkeyhint", enterKeyHint);
                    let activeCompositionGeneration = 0;
                    // A replaced input, or a composition superseded by invalidateComposition, must not reach the TextBox that
                    // now owns the shared input.
                    const isActiveComposition = () => input === BrowserInvisibleTextBoxViewExtension.inputElement
                        && activeCompositionGeneration === BrowserInvisibleTextBoxViewExtension.compositionGeneration;
                    // The input's value is the source of truth for the text, composition included: browsers apply the
                    // composition to the value themselves, and event order around compositionend varies by browser.
                    input.oninput = ev => {
                        let input = ev.target;
                        if (input !== BrowserInvisibleTextBoxViewExtension.inputElement) {
                            // A replaced input would push its text into the TextBox that now owns the shared input.
                            return;
                        }
                        if (BrowserInvisibleTextBoxViewExtension.isComposing && isActiveComposition()) {
                            BrowserInvisibleTextBoxViewExtension.syncCompositionFromInput(input);
                        }
                        else {
                            BrowserInvisibleTextBoxViewExtension.syncTextFromInput(input);
                        }
                    };
                    if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                        input.onpaste = ev => {
                            ev.preventDefault();
                            BrowserInvisibleTextBoxViewExtension.onNativePasteAsync(ev.clipboardData.getData("text"));
                        };
                        input.addEventListener("blur", (ev) => {
                            if (BrowserInvisibleTextBoxViewExtension.suppressBlurNotification
                                || BrowserInvisibleTextBoxViewExtension.isMovingToOwnSemanticInput(ev)) {
                                return;
                            }
                            // Captured now: by the time the UI thread applies it, another TextBox may own the input.
                            const ownerHandle = BrowserInvisibleTextBoxViewExtension.currentHandle;
                            BrowserInvisibleTextBoxViewExtension.enqueue(() => BrowserInvisibleTextBoxViewExtension._exports.OnNativeBlurAsync(ownerHandle));
                        });
                        // See below.
                        input.addEventListener("beforeinput", (ev) => {
                            if ((ev.inputType === "insertLineBreak" || ev.inputType === "insertParagraph") && !BrowserInvisibleTextBoxViewExtension.acceptsReturn) {
                                ev.preventDefault();
                                BrowserInvisibleTextBoxViewExtension.enqueue(() => BrowserInvisibleTextBoxViewExtension._exports.OnEnterKeyPressedAsync());
                            }
                        });
                    }
                    else {
                        input.onpaste = ev => {
                            const source = ev.clipboardData.getData("text");
                            const sourceLimit = BrowserInvisibleTextBoxViewExtension._exports.GetNativePasteSourceLimit();
                            BrowserInvisibleTextBoxViewExtension._exports.OnNativePaste(source.length > sourceLimit ? source.substring(0, sourceLimit) : source);
                            ev.preventDefault();
                        };
                        // C# drives focus one-way (StartEntry/EndEntry call focus()/blur()), so a blur the
                        // browser initiates on its own — e.g. tapping outside, or the touch-synthesized
                        // mousedown in issue 1 — is otherwise invisible to the FocusManager and LostFocus
                        // never fires. Report only those; managed-initiated blurs set suppressBlurNotification.
                        input.addEventListener("blur", (ev) => {
                            if (BrowserInvisibleTextBoxViewExtension.suppressBlurNotification
                                || BrowserInvisibleTextBoxViewExtension.isMovingToOwnSemanticInput(ev)) {
                                return;
                            }
                            BrowserInvisibleTextBoxViewExtension._exports.OnNativeBlur();
                        });
                        // Handle Enter key from Android virtual keyboards which don't fire keydown events.
                        // Android keyboards typically fire beforeinput with inputType "insertLineBreak" or "insertParagraph" instead.
                        input.addEventListener("beforeinput", (ev) => {
                            if ((ev.inputType === "insertLineBreak" || ev.inputType === "insertParagraph") && !BrowserInvisibleTextBoxViewExtension.acceptsReturn) {
                                ev.preventDefault();
                                BrowserInvisibleTextBoxViewExtension._exports.OnEnterKeyPressed();
                            }
                        });
                    }
                    BrowserInvisibleTextBoxViewExtension.attachTextInputKeyHandlers(input, acceptsReturn);
                    input.addEventListener("compositionstart", () => {
                        var _a;
                        if (input !== BrowserInvisibleTextBoxViewExtension.inputElement) {
                            return;
                        }
                        activeCompositionGeneration = ++BrowserInvisibleTextBoxViewExtension.compositionGeneration;
                        BrowserInvisibleTextBoxViewExtension.resetComposition();
                        // The IME now drives the selection; a restore pending from an earlier value assignment is stale.
                        BrowserInvisibleTextBoxViewExtension.waitingAsyncOnSelectionChange = false;
                        BrowserInvisibleTextBoxViewExtension.isComposing = true;
                        BrowserInvisibleTextBoxViewExtension.compositionStart = (_a = input.selectionStart) !== null && _a !== void 0 ? _a : 0;
                        BrowserInvisibleTextBoxViewExtension.syncedValue = input.value;
                    });
                    input.addEventListener("compositionupdate", (ev) => {
                        var _a;
                        if (!isActiveComposition()) {
                            return;
                        }
                        BrowserInvisibleTextBoxViewExtension.compositionText = (_a = ev.data) !== null && _a !== void 0 ? _a : "";
                        // Chromium selects the range the composition replaces before dispatching this event, which locates a
                        // re-composed word; reportComposition validates it against the applied text.
                        if (input.selectionStart !== null && input.selectionEnd !== null) {
                            BrowserInvisibleTextBoxViewExtension.pendingCompositionStart = Math.min(input.selectionStart, input.selectionEnd);
                        }
                    });
                    input.addEventListener("compositionend", (ev) => {
                        if (!isActiveComposition()) {
                            return;
                        }
                        // Firefox dispatches the commit's input event after compositionend. The committed value still belongs
                        // to the composition: the TextBox ends it with its final text, and RichEditBox keeps one undo step.
                        if (input.value !== BrowserInvisibleTextBoxViewExtension.syncedValue) {
                            BrowserInvisibleTextBoxViewExtension.syncCompositionFromInput(input);
                        }
                        const wasReported = BrowserInvisibleTextBoxViewExtension.isCompositionReported;
                        const textDiffers = BrowserInvisibleTextBoxViewExtension.pendingText !== null;
                        BrowserInvisibleTextBoxViewExtension.resetComposition();
                        if (wasReported) {
                            const data = ev.data;
                            if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                                BrowserInvisibleTextBoxViewExtension.enqueue(() => data.length > 0
                                    ? BrowserInvisibleTextBoxViewExtension._imeExports.OnCompositionCompletedAsync(data)
                                    : BrowserInvisibleTextBoxViewExtension._imeExports.OnCompositionCanceledAsync());
                            }
                            else if (data.length > 0) {
                                BrowserInvisibleTextBoxViewExtension._imeExports.OnCompositionCompleted(data);
                            }
                            else {
                                BrowserInvisibleTextBoxViewExtension._imeExports.OnCompositionCanceled();
                            }
                        }
                        if (textDiffers) {
                            // The TextBox re-applies its edits (a TextChanging filter, MaxLength) to the committed value and
                            // pushes the result to the input.
                            BrowserInvisibleTextBoxViewExtension.syncTextFromInput(input);
                        }
                    });
                    document.body.appendChild(input);
                    BrowserInvisibleTextBoxViewExtension.inputElement = input;
                }
                // Tells the TextBox which part of the input's value is being composed. The composition is applied to the
                // value by the browser and synced as text, so this only places the composition range (and its underline).
                static reportComposition(input) {
                    var _a, _b;
                    const text = BrowserInvisibleTextBoxViewExtension.compositionText;
                    if (!BrowserInvisibleTextBoxViewExtension.isCompositionReported && text.length === 0) {
                        return;
                    }
                    const value = input.value;
                    const caret = (_a = input.selectionStart) !== null && _a !== void 0 ? _a : value.length;
                    const pending = BrowserInvisibleTextBoxViewExtension.pendingCompositionStart;
                    BrowserInvisibleTextBoxViewExtension.pendingCompositionStart = -1;
                    const known = BrowserInvisibleTextBoxViewExtension.compositionStart;
                    // Outside Chromium the selection may not mark the replaced range, and repeated text could match it, so a
                    // composition keeps the start it was first reported at.
                    const candidates = BrowserInvisibleTextBoxViewExtension.isCompositionReported
                        ? [known, pending, caret - text.length]
                        : [pending, known, caret - text.length];
                    const start = (_b = candidates.find(s => s >= 0 && value.startsWith(text, s))) !== null && _b !== void 0 ? _b : Math.min(known, value.length);
                    BrowserInvisibleTextBoxViewExtension.compositionStart = start;
                    const starts = !BrowserInvisibleTextBoxViewExtension.isCompositionReported;
                    BrowserInvisibleTextBoxViewExtension.isCompositionReported = true;
                    const cursorPosition = Math.max(0, Math.min(caret - start, text.length));
                    if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                        BrowserInvisibleTextBoxViewExtension.enqueue(async () => {
                            if (starts) {
                                await BrowserInvisibleTextBoxViewExtension._imeExports.OnCompositionStartedAsync();
                            }
                            await BrowserInvisibleTextBoxViewExtension._imeExports.OnCompositionUpdatedAsync(text, cursorPosition, start);
                        });
                    }
                    else {
                        if (starts) {
                            BrowserInvisibleTextBoxViewExtension._imeExports.OnCompositionStarted();
                        }
                        BrowserInvisibleTextBoxViewExtension._imeExports.OnCompositionUpdated(text, cursorPosition, start);
                    }
                }
                static syncCompositionFromInput(input) {
                    // Before the text sync, so the TextBox knows the change belongs to the composition.
                    BrowserInvisibleTextBoxViewExtension.reportComposition(input);
                    BrowserInvisibleTextBoxViewExtension.syncTextFromInput(input);
                }
                static syncTextFromInput(input) {
                    BrowserInvisibleTextBoxViewExtension.syncedValue = input.value;
                    const [start, length] = BrowserInvisibleTextBoxViewExtension.selectionOf(input);
                    if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                        const value = input.value;
                        const generation = BrowserInvisibleTextBoxViewExtension.pushGeneration;
                        BrowserInvisibleTextBoxViewExtension.enqueue(() => BrowserInvisibleTextBoxViewExtension._exports.OnInputTextChangedAsync(value, start, length, generation));
                    }
                    else {
                        BrowserInvisibleTextBoxViewExtension._exports.OnInputTextChanged(input.value, start, length);
                    }
                }
                // Every composition field except compositionGeneration, which superseded composition events are checked against.
                static resetComposition() {
                    BrowserInvisibleTextBoxViewExtension.isComposing = false;
                    BrowserInvisibleTextBoxViewExtension.isCompositionReported = false;
                    BrowserInvisibleTextBoxViewExtension.compositionText = "";
                    BrowserInvisibleTextBoxViewExtension.pendingCompositionStart = -1;
                    BrowserInvisibleTextBoxViewExtension.pendingText = null;
                }
                // A textarea normalizes line breaks to \n, and an input strips them.
                static asInputValue(input, text) {
                    return input instanceof HTMLTextAreaElement ? text.replace(/\r\n?/g, "\n") : text.replace(/[\r\n]/g, "");
                }
                // Applies the same keydown/keyup guards used on the invisible <input> to any text input
                // that must delegate character insertion to managed TextBox KeyDown handling.
                // Without these guards, focused text inputs (e.g. the a11y semantic <input>) would insert
                // the character natively AND via the managed path, producing duplicated input.
                static attachTextInputKeyHandlers(input, acceptsReturn) {
                    input.addEventListener("keydown", (ev) => {
                        const acceptsReturnNow = input === BrowserInvisibleTextBoxViewExtension.inputElement
                            ? BrowserInvisibleTextBoxViewExtension.acceptsReturn
                            : acceptsReturn;
                        // During IME composition, let the browser/IME handle all keys.
                        // stopPropagation prevents BrowserKeyboardInputSource from calling preventDefault.
                        if (ev.isComposing) {
                            ev.stopPropagation();
                            return;
                        }
                        if (ev.ctrlKey || (ev.metaKey && BrowserInvisibleTextBoxViewExtension.isMacOS)) {
                            // Due to browser security considerations, we need to let the clipboard operations be handled natively.
                            // So, we do stopPropagation instead of preventDefault
                            if (ev.key == "c" || ev.key == "C" || ev.key == "v" || ev.key == "V" || ev.key == "x" || ev.key == "X") {
                                ev.stopPropagation();
                                return;
                            }
                        }
                        // Allow Enter key to propagate when the TextBox doesn't accept returns
                        // Desktop/iOS path: keydown is the reliable signal; let it bubble to document so
                        // BrowserKeyboardInputSource raises the managed KeyDown. The flag prevents the
                        // keyup branch below from dispatching a duplicate OnEnterKeyPressed.
                        // This enables focus navigation (e.g., Uno.Toolkit's AutoFocusNext) on mobile browsers
                        if ((ev.key === "Enter" || ev.keyCode === 13) && !acceptsReturnNow) {
                            // Don't call preventDefault() to allow the key event to propagate to document listeners
                            BrowserInvisibleTextBoxViewExtension.enterHandledByKeyDown = true;
                            return;
                        }
                        // Android soft keyboards fire all keys as keyCode 229 / key "Unidentified".
                        // The C# side cannot identify these (maps to VirtualKey.None), so let the browser
                        // handle them natively. Text changes sync via the oninput handler.
                        // stopPropagation prevents the document-level BrowserKeyboardInputSource from
                        // calling preventDefault() on the event.
                        if (ev.keyCode === BrowserInvisibleTextBoxViewExtension.ANDROID_IME_KEYCODE) {
                            ev.stopPropagation();
                            return;
                        }
                        // Some soft keyboards (Samsung Keyboard) send Backspace and Delete as keys without a physical code. The
                        // browser applies them too: an edit made by the TextBox would leave the keyboard's own copy of the text
                        // stale, and its next suggestion would replace the wrong range.
                        if (BrowserInvisibleTextBoxViewExtension.isSoftKeyboardDeletion(ev)) {
                            ev.stopPropagation();
                            return;
                        }
                        ev.preventDefault();
                    });
                    input.addEventListener("keyup", (ev) => {
                        const acceptsReturnNow = input === BrowserInvisibleTextBoxViewExtension.inputElement
                            ? BrowserInvisibleTextBoxViewExtension.acceptsReturn
                            : acceptsReturn;
                        // Android virtual keyboards (Gboard/SwiftKey/Samsung/AOSP) report keydown
                        // with keyCode 229 ("Unidentified") for Enter, which is stopPropagation'd
                        // above so it never reaches BrowserKeyboardInputSource. They DO report keyup
                        // with key === "Enter" though - use that to raise the managed KeyDown so
                        // focus-navigation patterns (Uno.Toolkit AutoFocusNext, FocusManager) work
                        // on Android browsers. The flag guards against double-dispatch on desktop/iOS,
                        // where the keydown branch already routed Enter through the document listener.
                        if (!acceptsReturnNow
                            && ev.key === "Enter"
                            && !BrowserInvisibleTextBoxViewExtension.enterHandledByKeyDown
                            && !ev.isComposing) {
                            ev.preventDefault();
                            // OnEnterKeyPressed raises both KeyDown and KeyUp: the document listener must not raise another KeyUp.
                            ev.stopPropagation();
                            if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                                BrowserInvisibleTextBoxViewExtension.enqueue(() => BrowserInvisibleTextBoxViewExtension._exports.OnEnterKeyPressedAsync());
                            }
                            else {
                                BrowserInvisibleTextBoxViewExtension._exports.OnEnterKeyPressed();
                            }
                        }
                        if (ev.key === "Enter" || ev.keyCode === 13) {
                            BrowserInvisibleTextBoxViewExtension.enterHandledByKeyDown = false;
                        }
                        if (BrowserInvisibleTextBoxViewExtension.isComposing
                            || ev.keyCode === BrowserInvisibleTextBoxViewExtension.ANDROID_IME_KEYCODE
                            || BrowserInvisibleTextBoxViewExtension.isSoftKeyboardDeletion(ev)) {
                            ev.stopPropagation();
                        }
                    });
                }
                static setEnterKeyHint(enterKeyHint) {
                    const input = BrowserInvisibleTextBoxViewExtension.inputElement;
                    if (input) {
                        input.setAttribute("enterkeyhint", enterKeyHint);
                    }
                }
                static setInputMode(inputMode) {
                    const input = BrowserInvisibleTextBoxViewExtension.inputElement;
                    if (input) {
                        input.setAttribute("inputmode", inputMode);
                    }
                }
                static setTextPredictionEnabled(enabled) {
                    const input = BrowserInvisibleTextBoxViewExtension.inputElement;
                    if (input) {
                        // Password inputs keep their password-manager hint.
                        if (!(input instanceof HTMLInputElement && input.type === "password")) {
                            input.autocomplete = enabled ? "on" : "off";
                        }
                        input.setAttribute("autocorrect", enabled ? "on" : "off");
                    }
                }
                static setSpellCheckEnabled(enabled) {
                    const input = BrowserInvisibleTextBoxViewExtension.inputElement;
                    if (input) {
                        input.spellcheck = enabled;
                    }
                }
                static setAcceptsReturn(acceptsReturn) {
                    BrowserInvisibleTextBoxViewExtension.acceptsReturn = acceptsReturn;
                    const input = BrowserInvisibleTextBoxViewExtension.inputElement;
                    if (input) {
                        input.dataset.unoAcceptsReturn = acceptsReturn ? "true" : "false";
                    }
                }
                static focus(handle, isPassword, text, acceptsReturn, inputMode, enterKeyHint) {
                    // Supersede any detach a preceding managed blur scheduled: focus is moving between
                    // TextBoxes, and detaching in between would dismiss the soft keyboard (see blur).
                    BrowserInvisibleTextBoxViewExtension.detachGeneration++;
                    const semanticElement = document.getElementById(`uno-semantics-${handle}`);
                    if (semanticElement && document.activeElement === semanticElement) {
                        BrowserInvisibleTextBoxViewExtension.detach();
                        return false;
                    }
                    const existingInput = BrowserInvisibleTextBoxViewExtension.inputElement;
                    if (existingInput != null && BrowserInvisibleTextBoxViewExtension.canRetarget(existingInput, isPassword, acceptsReturn)) {
                        // Reuse the shared input in place: mobile browsers keep the soft keyboard up across
                        // a TextBox-to-TextBox move only while an editable element stays focused throughout.
                        BrowserInvisibleTextBoxViewExtension.acceptsReturn = acceptsReturn;
                        existingInput.setAttribute("inputmode", inputMode);
                        existingInput.setAttribute("enterkeyhint", enterKeyHint);
                        BrowserInvisibleTextBoxViewExtension.setText(text);
                        // It's necessary to actually focus the native input, not just make it visible. This is particularly
                        // important to mobile browsers (to open the software keyboard) and for assistive technology to not steal
                        // events and properly recognize password inputs to not read it.
                        if (document.activeElement !== existingInput) {
                            existingInput.focus(BrowserInvisibleTextBoxViewExtension.focusOptions);
                        }
                    }
                    else {
                        // The element kind must change (input/textarea/password), or an IME composition is in
                        // progress and must not leak into the next TextBox. Focus the new element BEFORE
                        // removing the old one so focus hands off editable-to-editable without a gap that
                        // would dismiss the soft keyboard. The implicit blur of the old element is
                        // managed-initiated, so suppress its notification.
                        existingInput === null || existingInput === void 0 ? void 0 : existingInput.removeAttribute("id");
                        this.createInput(isPassword, text, acceptsReturn, inputMode, enterKeyHint);
                        BrowserInvisibleTextBoxViewExtension.runSuppressingBlur(() => {
                            BrowserInvisibleTextBoxViewExtension.inputElement.focus(BrowserInvisibleTextBoxViewExtension.focusOptions);
                            existingInput === null || existingInput === void 0 ? void 0 : existingInput.remove();
                        });
                    }
                    BrowserInvisibleTextBoxViewExtension.currentHandle = Number(handle);
                    // Set for whichever element ends up live: the shared input is reused across TextBoxes, so tagging
                    // it only on creation leaves the policy unreported for every retargeted entry session. Inspectable
                    // from the Web Inspector when diagnosing keyboard or IME placement reports.
                    BrowserInvisibleTextBoxViewExtension.inputElement.dataset.unoPlacement =
                        BrowserInvisibleTextBoxViewExtension.keepsInputOffscreen ? "offscreen" : "tracking";
                    // The retarget path keeps the input focused, so no focusin fires and the trailing-click
                    // guard never arms; arm it here for both paths (see installTrailingClickGuard).
                    if (BrowserInvisibleTextBoxViewExtension.lastPointerType === "touch"
                        || BrowserInvisibleTextBoxViewExtension.lastPointerType === "pen") {
                        BrowserInvisibleTextBoxViewExtension.swallowNextCanvasClick = true;
                    }
                    return true;
                }
                // The shared input can be handed to another TextBox without being recreated only when the
                // element kind it was created with still matches the target TextBox.
                static canRetarget(input, isPassword, acceptsReturn) {
                    if (BrowserInvisibleTextBoxViewExtension.isComposing) {
                        return false;
                    }
                    const needsTextArea = acceptsReturn && !isPassword;
                    if (input instanceof HTMLTextAreaElement) {
                        return needsTextArea;
                    }
                    return !needsTextArea
                        && (input.type === "password") === isPassword
                        && input.__unoAcceptsReturn === acceptsReturn;
                }
                // Runs a managed-initiated focus mutation with the blur listener muted, so it isn't
                // reported back to the FocusManager (which already drove the change). Callers make the
                // blur dispatch synchronously inside the window: detachCore blurs explicitly before
                // removing, and the swap path in focus() focuses the successor (implicitly blurring the
                // old input) before removing it.
                static runSuppressingBlur(action) {
                    BrowserInvisibleTextBoxViewExtension.suppressBlurNotification = true;
                    try {
                        action();
                    }
                    finally {
                        BrowserInvisibleTextBoxViewExtension.suppressBlurNotification = false;
                    }
                }
                // The accessibility layer moving focus to the owner's semantic input hands it the entry: the TextBox keeps focus.
                static isMovingToOwnSemanticInput(ev) {
                    var _a;
                    const handle = BrowserInvisibleTextBoxViewExtension.currentHandle;
                    return handle !== 0 && ((_a = ev.relatedTarget) === null || _a === void 0 ? void 0 : _a.id) === `uno-semantics-${handle}`;
                }
                static detachCore() {
                    var _a, _b;
                    BrowserInvisibleTextBoxViewExtension.detachGeneration++;
                    BrowserInvisibleTextBoxViewExtension.currentHandle = 0;
                    // Blur explicitly before removing: the .blur() method dispatches synchronously, so it
                    // lands inside the suppression window. WebKit can otherwise defer the implicit blur that
                    // fires on element removal past that window, which would clear the wrong TextBox's focus.
                    (_a = BrowserInvisibleTextBoxViewExtension.inputElement) === null || _a === void 0 ? void 0 : _a.blur();
                    (_b = BrowserInvisibleTextBoxViewExtension.inputElement) === null || _b === void 0 ? void 0 : _b.remove();
                    BrowserInvisibleTextBoxViewExtension.inputElement = null;
                }
                static blur(handle) {
                    // Managed-initiated blur (EndEntry): the FocusManager already knows focus is leaving.
                    const blurredHandle = Number(handle);
                    if (blurredHandle !== 0
                        && BrowserInvisibleTextBoxViewExtension.currentHandle !== 0
                        && blurredHandle !== BrowserInvisibleTextBoxViewExtension.currentHandle) {
                        // Stale blur from a TextBox that no longer owns the shared input; detaching now
                        // would tear down its successor's entry session.
                        return;
                    }
                    // Don't detach synchronously: when focus is moving to another TextBox, EndEntry runs
                    // before StartEntry in the same task, and detaching in between commits the soft-keyboard
                    // dismissal on iOS even though another TextBox is about to take over. Defer by one
                    // microtask; an intervening focus()/detach() supersedes this via detachGeneration.
                    const generation = ++BrowserInvisibleTextBoxViewExtension.detachGeneration;
                    queueMicrotask(() => {
                        if (generation === BrowserInvisibleTextBoxViewExtension.detachGeneration) {
                            BrowserInvisibleTextBoxViewExtension.runSuppressingBlur(BrowserInvisibleTextBoxViewExtension.detachCore);
                        }
                    });
                }
                static detach() {
                    BrowserInvisibleTextBoxViewExtension.runSuppressingBlur(BrowserInvisibleTextBoxViewExtension.detachCore);
                }
                static hasInput() {
                    return BrowserInvisibleTextBoxViewExtension.inputElement != null;
                }
                static setText(text) {
                    const input = BrowserInvisibleTextBoxViewExtension.inputElement;
                    if (input != null) {
                        // While a composition edits the text, the browser owns the value: overwriting it would destroy the
                        // composition. A TextBox text that differs from it (an app edit, MaxLength) is reconciled once it ends.
                        if (BrowserInvisibleTextBoxViewExtension.isCompositionReported) {
                            BrowserInvisibleTextBoxViewExtension.pendingText = BrowserInvisibleTextBoxViewExtension.asInputValue(input, text) === input.value ? null : text;
                            return;
                        }
                        BrowserInvisibleTextBoxViewExtension.pendingText = null;
                        // input could be null beccause we could call setText without focusing first
                        // Compared as the input holds it (a textarea's \n for the TextBox's \r): assigning an equivalent value
                        // would look like an outside edit to the keyboard.
                        if (BrowserInvisibleTextBoxViewExtension.asInputValue(input, text) !== input.value) {
                            // When setting input.value, the browser will try to set the selection to the end, which isn't what we want.
                            // The browser doesn't raise onselectionchange synchronously though, so we set a flag that we're waiting
                            // for a future selection change that is the result of setting value.
                            // And we set the existing values of selection start and selection end.
                            // On the next onselectionchange event, we will ignore the browser provided selection and use these values.
                            // Also, in case we got a managed selection in between here and the next onselectionchange, we will
                            // use that instead (see updateSelection below).
                            BrowserInvisibleTextBoxViewExtension.waitingAsyncOnSelectionChange = true;
                            BrowserInvisibleTextBoxViewExtension.nextSelectionStart = input.selectionStart;
                            BrowserInvisibleTextBoxViewExtension.nextSelectionEnd = input.selectionEnd;
                            BrowserInvisibleTextBoxViewExtension.nextSelectionDirection = input.selectionDirection;
                            input.value = text;
                            BrowserInvisibleTextBoxViewExtension.pushGeneration++;
                            BrowserInvisibleTextBoxViewExtension.waitingSelectionValue = input.value;
                            BrowserInvisibleTextBoxViewExtension.syncedValue = input.value;
                        }
                    }
                }
                static replaceText(start, length, replacement) {
                    const input = BrowserInvisibleTextBoxViewExtension.inputElement;
                    if (input == null || BrowserInvisibleTextBoxViewExtension.isCompositionReported) {
                        return;
                    }
                    start = Math.max(0, Math.min(start, input.value.length));
                    const end = Math.max(start, Math.min(start + length, input.value.length));
                    input.setRangeText(replacement, start, end, "preserve");
                    BrowserInvisibleTextBoxViewExtension.pushGeneration++;
                    BrowserInvisibleTextBoxViewExtension.syncedValue = input.value;
                }
                static invalidateComposition() {
                    // The TextBox ended the composition, so its text wins over the value the composition left.
                    const text = BrowserInvisibleTextBoxViewExtension.pendingText;
                    BrowserInvisibleTextBoxViewExtension.compositionGeneration++;
                    BrowserInvisibleTextBoxViewExtension.resetComposition();
                    if (text !== null) {
                        BrowserInvisibleTextBoxViewExtension.setText(text);
                    }
                }
                static restartComposition() {
                    BrowserInvisibleTextBoxViewExtension.invalidateComposition();
                    const input = BrowserInvisibleTextBoxViewExtension.inputElement;
                    if (input == null || document.activeElement !== input) {
                        return;
                    }
                    const selectionStart = input.selectionStart;
                    const selectionEnd = input.selectionEnd;
                    const selectionDirection = input.selectionDirection;
                    // Managed-initiated: reporting this blur would unfocus the TextBox that owns the session.
                    BrowserInvisibleTextBoxViewExtension.runSuppressingBlur(() => {
                        input.blur();
                        input.focus({ preventScroll: true });
                    });
                    if (selectionStart !== null && selectionEnd !== null) {
                        input.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
                    }
                }
                static updateSize(width, height) {
                    const input = BrowserInvisibleTextBoxViewExtension.inputElement;
                    // Sized like the TextBox only where the input is positioned over it: a multi-line TextBox reports
                    // its full content height, which would stretch an off-screen input back into the viewport.
                    if (input != null && !BrowserInvisibleTextBoxViewExtension.keepsInputOffscreen) {
                        input.style.width = `${width}px`;
                        input.style.height = `${height}px`;
                    }
                }
                static updatePosition(x, y) {
                    const input = BrowserInvisibleTextBoxViewExtension.inputElement;
                    if (input != null && !BrowserInvisibleTextBoxViewExtension.keepsInputOffscreen) {
                        input.style.top = `${Math.round(y)}px`;
                        input.style.left = `${Math.round(x)}px`;
                    }
                }
                // syncingFromNative: the TextBox is applying a change the input reported, so this echoes the input's own state.
                static updateSelection(start, length, direction, syncingFromNative) {
                    const input = BrowserInvisibleTextBoxViewExtension.inputElement;
                    // While a composition edits the text, only a caret the user moved elsewhere (a tap) is pushed, which
                    // lets the IME commit the composition. Echoes of the input's own selection would disturb it.
                    if (BrowserInvisibleTextBoxViewExtension.isCompositionReported
                        && (syncingFromNative || ((input === null || input === void 0 ? void 0 : input.selectionStart) === start && (input === null || input === void 0 ? void 0 : input.selectionEnd) === start + length))) {
                        return;
                    }
                    // See comment in setText.
                    if (BrowserInvisibleTextBoxViewExtension.waitingAsyncOnSelectionChange) {
                        BrowserInvisibleTextBoxViewExtension.nextSelectionStart = start;
                        BrowserInvisibleTextBoxViewExtension.nextSelectionEnd = start + length;
                        BrowserInvisibleTextBoxViewExtension.nextSelectionDirection = direction;
                    }
                    BrowserInvisibleTextBoxViewExtension.pushGeneration++;
                    input === null || input === void 0 ? void 0 : input.setSelectionRange(start, start + length, direction);
                }
            }
            BrowserInvisibleTextBoxViewExtension.isMacOS = (_a = navigator === null || navigator === void 0 ? void 0 : navigator.platform.toUpperCase().includes('MAC')) !== null && _a !== void 0 ? _a : false;
            BrowserInvisibleTextBoxViewExtension.offscreenTop = "-10000px";
            // The InputPane drives the bring-into-view of the focused TextBox; the browser's own scroll-to-focus
            // would only pan the visual viewport (see keepsInputOffscreen).
            BrowserInvisibleTextBoxViewExtension.focusOptions = { preventScroll: true };
            // Visual handle of the TextBox that currently owns the shared input, so a stale managed
            // blur from a TextBox that already lost it cannot detach its successor's input.
            BrowserInvisibleTextBoxViewExtension.currentHandle = 0;
            // Bumped by focus()/detachCore() to supersede the deferred detach scheduled by blur():
            // a blur immediately followed by a focus is a TextBox-to-TextBox move, and detaching
            // would needlessly dismiss the soft keyboard (see blur).
            BrowserInvisibleTextBoxViewExtension.detachGeneration = 0;
            BrowserInvisibleTextBoxViewExtension.compositionText = "";
            BrowserInvisibleTextBoxViewExtension.compositionStart = 0;
            BrowserInvisibleTextBoxViewExtension.pendingCompositionStart = -1;
            // The TextBox's text, set while the browser owns the value during a composition (see setText).
            BrowserInvisibleTextBoxViewExtension.pendingText = null;
            // The input's value as last synced with the TextBox, either way. A commit the browser applied without an input
            // event yet leaves the value ahead of it.
            BrowserInvisibleTextBoxViewExtension.syncedValue = null;
            // Counts the UI thread's writes to the focused input (text, selection), by the TextBox or by accessibility for
            // the semantic input. A notification queued for the UI thread carries the count it was taken at, so the TextBox
            // can tell it is behind one of them (see getSelectionState).
            BrowserInvisibleTextBoxViewExtension.pushGeneration = 0;
            BrowserInvisibleTextBoxViewExtension.compositionGeneration = 0;
            // Single ordered chain for all JS→managed text interop in MT mode.
            // Guarantees callbacks reach managed code in the exact order the browser dispatched the events.
            // Not used in ST mode.
            BrowserInvisibleTextBoxViewExtension.interopQueue = Promise.resolve();
            // Android soft keyboards report all key events with keyCode 229 ("Unidentified").
            // Text changes are synced via the oninput handler instead.
            BrowserInvisibleTextBoxViewExtension.ANDROID_IME_KEYCODE = 229;
            Runtime.BrowserInvisibleTextBoxViewExtension = BrowserInvisibleTextBoxViewExtension;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            class BrowserKeyboardInputSource {
                static initialize(inputSource) {
                    if (BrowserKeyboardInputSource._exports == undefined) {
                        const browserExports = Runtime.WebAssemblyWindowWrapper.getAssemblyExports();
                        BrowserKeyboardInputSource._exports = browserExports.Uno.UI.Runtime.BrowserKeyboardInputSource;
                    }
                    BrowserKeyboardInputSource._source = inputSource;
                    BrowserKeyboardInputSource.subscribeKeyboardEvents();
                }
                static subscribeKeyboardEvents() {
                    document.addEventListener("keydown", BrowserKeyboardInputSource.onKeyboardEvent);
                    document.addEventListener("keyup", BrowserKeyboardInputSource.onKeyboardEvent);
                }
                static onKeyboardEvent(evt) {
                    // When the Enable Accessibility button is still in the DOM,
                    // allow Tab to reach it via native browser focus navigation
                    // before the managed FocusManager intercepts it.
                    if (evt.key === "Tab" && Runtime.Accessibility.isEnableAccessibilityButtonActive()) {
                        const active = document.activeElement;
                        const isOnButton = active instanceof HTMLElement && active.id === "uno-enable-accessibility";
                        if (evt.type === "keydown") {
                            // No element focused yet — let browser Tab to the prepended button
                            const isUnfocused = !active || active === document.body || active === document.documentElement;
                            if (isUnfocused) {
                                return;
                            }
                            // Button focused + Shift+Tab — let browser move focus back naturally
                            if (isOnButton && evt.shiftKey) {
                                return;
                            }
                            // Button focused + Tab (no shift) — fall through to managed FocusManager
                        }
                        // Don't route keyup to managed code while on the button
                        if (evt.type === "keyup" && isOnButton) {
                            return;
                        }
                    }
                    if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                        BrowserKeyboardInputSource._exports.OnNativeKeyboardEventAsync(BrowserKeyboardInputSource._source, evt.type == "keydown", evt.ctrlKey, evt.shiftKey, evt.altKey, evt.metaKey, evt.code, evt.key);
                        // preventDefault() is always called because we cannot wait for the C# result.
                        evt.preventDefault();
                    }
                    else {
                        let result = BrowserKeyboardInputSource._exports.OnNativeKeyboardEvent(BrowserKeyboardInputSource._source, evt.type == "keydown", evt.ctrlKey, evt.shiftKey, evt.altKey, evt.metaKey, evt.code, evt.key);
                        if (result == Runtime.HtmlEventDispatchResult.PreventDefault) {
                            evt.preventDefault();
                        }
                    }
                }
            }
            Runtime.BrowserKeyboardInputSource = BrowserKeyboardInputSource;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            class BrowserMediaPlayerExtension {
                static buildImports() {
                    BrowserMediaPlayerExtension.unoExports = Runtime.WebAssemblyWindowWrapper.getAssemblyExports().Uno.UI.Runtime.BrowserMediaPlayerExtension;
                }
                static getVideoPlaybackRate(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        return videoElement.playbackRate;
                    }
                    return 1;
                }
                static setVideoPlaybackRate(elementId, playbackRate) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        videoElement.playbackRate = playbackRate;
                        videoElement.buffered;
                    }
                }
                static getIsVideoLooped(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        return videoElement.loop;
                    }
                    return false;
                }
                static setIsVideoLooped(elementId, isLooped) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        videoElement.loop = isLooped;
                    }
                }
                static getDuration(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        return videoElement.duration;
                    }
                    return 0;
                }
                static setSource(elementId, uri) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        videoElement.src = uri;
                        videoElement.load();
                    }
                }
                static play(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        videoElement.play();
                    }
                }
                static pause(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        videoElement.pause();
                    }
                }
                static stop(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        videoElement.load(); // this is not a typo, loading an already-loaded video resets (i.e. stops) it.
                    }
                }
                static getPosition(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        return videoElement.currentTime;
                    }
                    return 0;
                }
                static setPosition(elementId, position) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        videoElement.currentTime = position;
                    }
                }
                static setMuted(elementId, muted) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        videoElement.muted = muted;
                    }
                }
                static setVolume(elementId, volume) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        videoElement.volume = volume;
                    }
                }
                static setupEvents(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                            videoElement.onloadedmetadata = e => BrowserMediaPlayerExtension.unoExports.OnLoadedMetadataAsync(elementId, videoElement.videoWidth !== 0);
                            videoElement.onstalled = e => BrowserMediaPlayerExtension.unoExports.OnStalledAsync(elementId);
                            videoElement.onratechange = e => BrowserMediaPlayerExtension.unoExports.OnRateChangeAsync(elementId);
                            videoElement.ondurationchange = e => BrowserMediaPlayerExtension.unoExports.OnDurationChangeAsync(elementId);
                            videoElement.onended = e => BrowserMediaPlayerExtension.unoExports.OnEndedAsync(elementId);
                            videoElement.onerror = e => BrowserMediaPlayerExtension.unoExports.OnErrorAsync(elementId);
                            videoElement.onpause = e => BrowserMediaPlayerExtension.unoExports.OnPauseAsync(elementId);
                            videoElement.onplaying = e => BrowserMediaPlayerExtension.unoExports.OnPlayingAsync(elementId);
                            videoElement.onseeked = e => BrowserMediaPlayerExtension.unoExports.OnSeekedAsync(elementId);
                            videoElement.onvolumechange = e => BrowserMediaPlayerExtension.unoExports.OnVolumeChangeAsync(elementId);
                            // videoElement.ontimeupdate = e => BrowserMediaPlayerExtension.unoExports.OnTimeUpdateAsync(elementId);
                        }
                        else {
                            videoElement.onloadedmetadata = e => BrowserMediaPlayerExtension.unoExports.OnLoadedMetadata(elementId, videoElement.videoWidth !== 0);
                            videoElement.onstalled = e => BrowserMediaPlayerExtension.unoExports.OnStalled(elementId);
                            videoElement.onratechange = e => BrowserMediaPlayerExtension.unoExports.OnRateChange(elementId);
                            videoElement.ondurationchange = e => BrowserMediaPlayerExtension.unoExports.OnDurationChange(elementId);
                            videoElement.onended = e => BrowserMediaPlayerExtension.unoExports.OnEnded(elementId);
                            videoElement.onerror = e => BrowserMediaPlayerExtension.unoExports.OnError(elementId);
                            videoElement.onpause = e => BrowserMediaPlayerExtension.unoExports.OnPause(elementId);
                            videoElement.onplaying = e => BrowserMediaPlayerExtension.unoExports.OnPlaying(elementId);
                            videoElement.onseeked = e => BrowserMediaPlayerExtension.unoExports.OnSeeked(elementId);
                            videoElement.onvolumechange = e => BrowserMediaPlayerExtension.unoExports.OnVolumeChange(elementId);
                            // videoElement.ontimeupdate = e => BrowserMediaPlayerExtension.unoExports.OnTimeUpdate(elementId);
                        }
                    }
                }
            }
            Runtime.BrowserMediaPlayerExtension = BrowserMediaPlayerExtension;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            class BrowserMediaPlayerPresenterExtension {
                static buildImports() {
                    BrowserMediaPlayerPresenterExtension.unoExports = Runtime.WebAssemblyWindowWrapper.getAssemblyExports().Uno.UI.Runtime.BrowserMediaPlayerPresenterExtension;
                }
                static getVideoNaturalHeight(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        return videoElement.videoHeight;
                    }
                    return 0;
                }
                static getVideoNaturalWidth(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        return videoElement.videoWidth;
                    }
                    return 0;
                }
                static requestFullscreen(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        videoElement.requestFullscreen();
                    }
                }
                static exitFullscreen(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement && document.fullscreenElement === videoElement) {
                        document.exitFullscreen();
                    }
                }
                static requestPictureInPicture(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        // The cast is here because tsc complains about requestPictureInPicture not being present in HTMLVideoElement
                        videoElement.requestPictureInPicture();
                    }
                }
                static exitPictureInPicture(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement && document.fullscreenElement === videoElement) {
                        // The cast is here because tsc complains about exitPictureInPicture not being present in Document
                        document.exitPictureInPicture();
                    }
                }
                static updateStretch(elementId, stretch) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        switch (stretch) {
                            case "None":
                                videoElement.style.objectFit = "none";
                                break;
                            case "Fill":
                                videoElement.style.objectFit = "fill";
                                break;
                            case "Uniform":
                                videoElement.style.objectFit = "contain";
                                break;
                            case "UniformToFill":
                                videoElement.style.objectFit = "cover";
                                break;
                        }
                    }
                }
                static setupEvents(elementId) {
                    const videoElement = document.getElementById(elementId);
                    if (videoElement) {
                        videoElement.onfullscreenchange = e => {
                            if (!document.fullscreenElement) {
                                if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                                    BrowserMediaPlayerPresenterExtension.unoExports.OnExitFullscreenAsync(elementId);
                                }
                                else {
                                    BrowserMediaPlayerPresenterExtension.unoExports.OnExitFullscreen(elementId);
                                }
                            }
                        };
                    }
                }
            }
            Runtime.BrowserMediaPlayerPresenterExtension = BrowserMediaPlayerPresenterExtension;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var NativeElementHosting;
        (function (NativeElementHosting) {
            class BrowserHtmlElement {
                static async initialize() {
                    let anyModule = window.Module;
                    if (anyModule.getAssemblyExports !== undefined) {
                        const browserExports = await anyModule.getAssemblyExports("Uno.UI");
                        if (globalThis.Uno.UI.Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                            BrowserHtmlElement.dispatchEventNativeElementMethod = browserExports.Uno.UI.NativeElementHosting.BrowserHtmlElement.DispatchEventNativeElementMethodAsync;
                        }
                        else {
                            BrowserHtmlElement.dispatchEventNativeElementMethod = browserExports.Uno.UI.NativeElementHosting.BrowserHtmlElement.DispatchEventNativeElementMethod;
                        }
                    }
                    else {
                        throw `BrowserHtmlElement: Unable to find dotnet exports`;
                    }
                }
                static setSvgClipPathForNativeElementHost(path, fillType) {
                    if (!document.getElementById("unoNativeElementHostClipPath")) {
                        const svgContainer = document.createElementNS("http://www.w3.org/2000/svg", "svg");
                        svgContainer.setAttribute("width", "0");
                        svgContainer.setAttribute("height", "0");
                        const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
                        const clipPath = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
                        clipPath.setAttribute("id", "unoNativeElementHostClipPath");
                        this.clipPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
                        clipPath.appendChild(this.clipPath);
                        defs.appendChild(clipPath);
                        svgContainer.appendChild(defs);
                        document.body.appendChild(svgContainer);
                    }
                    this.clipPath.setAttribute("d", path);
                    this.clipPath.setAttribute("clip-rule", fillType);
                }
                static setSvgClipPathForNativeElementHostAsync(path, fillType) {
                    BrowserHtmlElement.setSvgClipPathForNativeElementHost(path, fillType);
                    return Promise.resolve();
                }
                static getNativeElementHost() {
                    let nativeElementHost = document.getElementById("uno-native-element-host");
                    if (!nativeElementHost) {
                        nativeElementHost = document.createElement("div");
                        nativeElementHost.id = "uno-native-element-host";
                        nativeElementHost.style.position = "absolute";
                        nativeElementHost.style.height = "100%";
                        nativeElementHost.style.width = "100%";
                        nativeElementHost.style.overflow = "hidden";
                        nativeElementHost.style.clipPath = "url(#unoNativeElementHostClipPath)";
                        let unoBody = document.getElementById("uno-body");
                        unoBody.appendChild(nativeElementHost);
                    }
                    return nativeElementHost;
                }
                static isNativeElement(content) {
                    for (let child of this.getNativeElementHost().children) {
                        if (child.id === content) {
                            return true;
                        }
                    }
                    return false;
                }
                static attachNativeElement(content, unoElementId) {
                    let element = this.getElementOrThrow(content);
                    element.hidden = false;
                    BrowserHtmlElement.attachedElements.set(element, unoElementId);
                    BrowserHtmlElement.ensureFocusListener();
                }
                static detachNativeElement(content) {
                    // A fling still running against this element would keep scrolling a ScrollViewer it is no
                    // longer part of.
                    Uno.UI.Runtime.BrowserPointerInputSource.cancelNativeScrollInertiaFor(content);
                    let element = this.getElementOrThrow(content);
                    element.hidden = true;
                    BrowserHtmlElement.attachedElements.delete(element);
                }
                // The pointer events that move browser focus into a hosted element are left to the browser and never
                // reach XAML, so focus entering one is reported explicitly to move XAML focus along with it.
                static ensureFocusListener() {
                    if (BrowserHtmlElement.onNativeElementFocusedMethod) {
                        return;
                    }
                    const exports = Uno.UI.Runtime.WebAssemblyWindowWrapper.getAssemblyExports().Uno.UI.Runtime.BrowserNativeElementHostingExtension;
                    if (Uno.UI.Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                        BrowserHtmlElement.onNativeElementFocusedMethod = exports.OnNativeElementFocusedAsync;
                        BrowserHtmlElement.onNativeElementBlurredMethod = exports.OnNativeElementBlurredAsync;
                    }
                    else {
                        BrowserHtmlElement.onNativeElementFocusedMethod = exports.OnNativeElementFocused;
                        BrowserHtmlElement.onNativeElementBlurredMethod = exports.OnNativeElementBlurred;
                    }
                    document.addEventListener("focusin", evt => {
                        const unoElementId = BrowserHtmlElement.findAttachedElementId(evt.target);
                        if (unoElementId !== null) {
                            BrowserHtmlElement.onNativeElementFocusedMethod(unoElementId);
                        }
                    }, { capture: true });
                    // Focus moving within the same hosted element isn't a loss.
                    document.addEventListener("focusout", evt => {
                        const unoElementId = BrowserHtmlElement.findAttachedElementId(evt.target);
                        if (unoElementId !== null && BrowserHtmlElement.findAttachedElementId(evt.relatedTarget) !== unoElementId) {
                            BrowserHtmlElement.onNativeElementBlurredMethod(unoElementId);
                        }
                    }, { capture: true });
                    // Focus moving into an iframe raises no focusin in this document, only a blur of this window,
                    // with the iframe already active. Focus leaving it again only raises a focus of this window.
                    window.addEventListener("blur", evt => {
                        if (evt.target === window && document.activeElement instanceof HTMLIFrameElement) {
                            const unoElementId = BrowserHtmlElement.findAttachedElementId(document.activeElement);
                            if (unoElementId !== null) {
                                BrowserHtmlElement.focusedIframeElementId = unoElementId;
                                BrowserHtmlElement.onNativeElementFocusedMethod(unoElementId);
                            }
                        }
                    }, { capture: true });
                    window.addEventListener("focus", evt => {
                        const unoElementId = BrowserHtmlElement.focusedIframeElementId;
                        if (evt.target === window && unoElementId !== null) {
                            BrowserHtmlElement.focusedIframeElementId = null;
                            if (BrowserHtmlElement.findAttachedElementId(document.activeElement) !== unoElementId) {
                                BrowserHtmlElement.onNativeElementBlurredMethod(unoElementId);
                            }
                        }
                    }, { capture: true });
                }
                static findAttachedElementId(target) {
                    var _a, _b;
                    const hostElement = document.getElementById("uno-native-element-host");
                    if (!hostElement) {
                        return null;
                    }
                    let node = target;
                    while (node) {
                        if (node.parentNode === hostElement) {
                            return node instanceof HTMLElement
                                ? (_a = BrowserHtmlElement.attachedElements.get(node)) !== null && _a !== void 0 ? _a : null
                                : null;
                        }
                        node = (_b = node.parentNode) !== null && _b !== void 0 ? _b : (node.getRootNode() instanceof ShadowRoot ? node.getRootNode().host : null);
                    }
                    return null;
                }
                static arrangeNativeElement(content, x, y, width, height) {
                    let element = this.getElementOrThrow(content);
                    element.style.position = "absolute";
                    element.style.left = `${x}px`;
                    element.style.top = `${y}px`;
                    element.style.width = `${width}px`;
                    element.style.height = `${height}px`;
                }
                static changeNativeElementOpacity(content, opacity) {
                    let element = this.getElementOrThrow(content);
                    element.style.opacity = opacity.toString();
                }
                static createHtmlElement(id, tagName) {
                    let element = document.createElement(tagName);
                    element.id = id;
                    element.hidden = true;
                    this.getNativeElementHost().appendChild(element);
                }
                static disposeHtmlElement(id) {
                    this.getElementOrThrow(id).remove();
                }
                static setZIndex(id, zIndex) {
                    let element = this.getElementOrThrow(id);
                    element.style.zIndex = zIndex.toString();
                }
                static createSampleComponent(parentId, text) {
                    let element = this.getElementOrThrow(parentId);
                    let btn = document.createElement("button");
                    btn.textContent = text;
                    btn.style.display = "inline-block";
                    btn.style.width = "100%";
                    btn.style.height = "100%";
                    btn.style.backgroundColor = "#ff69b4"; /* Hot pink */
                    btn.style.color = "white";
                    element.appendChild(btn);
                    element.addEventListener("pointerdown", _ => alert(`button ${text} clicked`));
                }
                static setStyleString(elementId, name, value) {
                    const element = this.getElementOrThrow(elementId);
                    element.style.setProperty(name, value);
                }
                static resetStyle(elementId, names) {
                    const element = this.getElementOrThrow(elementId);
                    for (const name of names) {
                        element.style.setProperty(name, "");
                    }
                }
                static setClasses(elementId, cssClassesList, classIndex) {
                    const element = this.getElementOrThrow(elementId);
                    for (let i = 0; i < cssClassesList.length; i++) {
                        if (i === classIndex) {
                            element.classList.add(cssClassesList[i]);
                        }
                        else {
                            element.classList.remove(cssClassesList[i]);
                        }
                    }
                }
                static setUnsetCssClasses(elementId, classesToUnset) {
                    const element = this.getElementOrThrow(elementId);
                    classesToUnset.forEach(c => {
                        element.classList.remove(c);
                    });
                }
                static setAttribute(elementId, name, value) {
                    const element = this.getElementOrThrow(elementId);
                    element.setAttribute(name, value);
                }
                static getAttribute(elementId, name) {
                    const element = this.getElementOrThrow(elementId);
                    return element.getAttribute(name);
                }
                static removeAttribute(elementId, name) {
                    const element = this.getElementOrThrow(elementId);
                    element.removeAttribute(name);
                }
                static setContentHtml(elementId, html) {
                    const element = this.getElementOrThrow(elementId);
                    element.innerHTML = html;
                }
                static setInputPolicy(elementId, unoElementId, value) {
                    const element = this.getElementOrThrow(elementId);
                    BrowserHtmlElement.inputPolicies.set(element, { policy: value, unoElementId: unoElementId });
                    element.dataset.unoNativeInputPolicy = value.toString();
                }
                /** Returns the policy registered by managed code for this exact element, or null if it has none. */
                static getInputPolicy(element) {
                    var _a;
                    return (_a = BrowserHtmlElement.inputPolicies.get(element)) !== null && _a !== void 0 ? _a : null;
                }
                static registerNativeHtmlEvent(owner, elementId, eventName, managedHandler) {
                    const element = this.getElementOrThrow(elementId);
                    if (!BrowserHtmlElement.dispatchEventNativeElementMethod) {
                        throw `BrowserHtmlElement: The initialize method has not been called`;
                    }
                    const eventHandler = (event) => {
                        BrowserHtmlElement.dispatchEventNativeElementMethod(owner, eventName, managedHandler, event);
                    };
                    // Register the handler using a string representation of the managed handler
                    // the managed representation assumes that the string contains a unique id.
                    BrowserHtmlElement.nativeHandlersMap["" + managedHandler] = eventHandler;
                    element.addEventListener(eventName, eventHandler);
                }
                static unregisterNativeHtmlEvent(elementId, eventName, managedHandler) {
                    const element = this.getElementOrThrow(elementId);
                    if (!BrowserHtmlElement.dispatchEventNativeElementMethod) {
                        throw `BrowserHtmlElement: The initialize method has not been called`;
                    }
                    const key = "" + managedHandler;
                    const eventHandler = BrowserHtmlElement.nativeHandlersMap[key];
                    if (eventHandler) {
                        element.removeEventListener(eventName, eventHandler);
                        delete BrowserHtmlElement.nativeHandlersMap[key];
                    }
                }
                static invokeJS(command) {
                    return String(eval(command) || "");
                }
                static async invokeAsync(command) {
                    // Preseve the original emscripten marshalling semantics
                    // to always return a valid string.
                    var result = await eval(command);
                    return String(result || "");
                }
                /**
                 * Returns the element with the given id, or throws an error if not found.
                 */
                static getElementOrThrow(id) {
                    const element = document.getElementById(id);
                    if (!element) {
                        throw new Error(`BrowserHtmlElement: Element with id '${id}' not found.`);
                    }
                    return element;
                }
            }
            /** Native elements created with the BrowserHtmlElement class */
            BrowserHtmlElement.nativeHandlersMap = {};
            /** The managed UnoElementId of each attached element, keyed by element reference (not by the spoofable DOM id). */
            BrowserHtmlElement.attachedElements = new WeakMap();
            /** The attached element whose iframe was reported focused, until this window gets focus back. */
            BrowserHtmlElement.focusedIframeElementId = null;
            /**
             * Input policies of the hosted elements, keyed by element reference.
             * The map - not the DOM attribute - is the source of truth: hosted HTML is app- or third-party-supplied
             * and could otherwise carry a data-uno-native-input-policy attribute of its own to opt itself in.
             * The attribute is still written because uno.css keys the touch-action override off it.
             */
            BrowserHtmlElement.inputPolicies = new WeakMap();
            NativeElementHosting.BrowserHtmlElement = BrowserHtmlElement;
        })(NativeElementHosting = UI.NativeElementHosting || (UI.NativeElementHosting = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            //import PointerDeviceType = Windows.Devices.Input.PointerDeviceType;
            let HtmlPointerEvent;
            (function (HtmlPointerEvent) {
                HtmlPointerEvent[HtmlPointerEvent["pointerover"] = 1] = "pointerover";
                HtmlPointerEvent[HtmlPointerEvent["pointerout"] = 2] = "pointerout";
                HtmlPointerEvent[HtmlPointerEvent["pointerdown"] = 4] = "pointerdown";
                HtmlPointerEvent[HtmlPointerEvent["pointerup"] = 8] = "pointerup";
                HtmlPointerEvent[HtmlPointerEvent["pointercancel"] = 16] = "pointercancel";
                // Optional pointer events
                HtmlPointerEvent[HtmlPointerEvent["pointermove"] = 32] = "pointermove";
                HtmlPointerEvent[HtmlPointerEvent["lostpointercapture"] = 64] = "lostpointercapture";
                HtmlPointerEvent[HtmlPointerEvent["wheel"] = 128] = "wheel";
            })(HtmlPointerEvent = Runtime.HtmlPointerEvent || (Runtime.HtmlPointerEvent = {}));
            // TODO: Duplicate of Uno.UI.HtmlEventDispatchResult to merge!
            let HtmlEventDispatchResult;
            (function (HtmlEventDispatchResult) {
                HtmlEventDispatchResult[HtmlEventDispatchResult["Ok"] = 0] = "Ok";
                HtmlEventDispatchResult[HtmlEventDispatchResult["StopPropagation"] = 1] = "StopPropagation";
                HtmlEventDispatchResult[HtmlEventDispatchResult["PreventDefault"] = 2] = "PreventDefault";
                HtmlEventDispatchResult[HtmlEventDispatchResult["NotDispatched"] = 128] = "NotDispatched";
            })(HtmlEventDispatchResult = Runtime.HtmlEventDispatchResult || (Runtime.HtmlEventDispatchResult = {}));
            // TODO: Duplicate of Windows.Devices.Input.PointerDeviceType to import instead of duplicate!
            let PointerDeviceType;
            (function (PointerDeviceType) {
                PointerDeviceType[PointerDeviceType["Touch"] = 0] = "Touch";
                PointerDeviceType[PointerDeviceType["Pen"] = 1] = "Pen";
                PointerDeviceType[PointerDeviceType["Mouse"] = 2] = "Mouse";
            })(PointerDeviceType = Runtime.PointerDeviceType || (Runtime.PointerDeviceType = {}));
            let NativeElementInputPolicy;
            (function (NativeElementInputPolicy) {
                NativeElementInputPolicy[NativeElementInputPolicy["NativeOnly"] = 0] = "NativeOnly";
                NativeElementInputPolicy[NativeElementInputPolicy["Negotiated"] = 1] = "Negotiated";
            })(NativeElementInputPolicy = Runtime.NativeElementInputPolicy || (Runtime.NativeElementInputPolicy = {}));
            class BrowserPointerInputSource {
                constructor(manageSource) {
                    // Cached reference to #uno-native-element-host. Refreshed if detached/replaced.
                    this._nativeElementHost = null;
                    this._nativeScrollGesture = null;
                    this._nativeScrollInertiaFrame = null;
                    this._nativeScrollInertiaSession = 0;
                    this._nativeScrollInertiaGesture = null;
                    this._hasNativeScrollAnswer = false;
                    this._lastNativeScrollElementId = 0;
                    this._lastNativeScrollAxis = null;
                    this._lastNativeScrollSign = 0;
                    this._lastNativeScrollAnswerTimestamp = 0;
                    this._lastNativeScrollAccepted = true;
                    this._bootTime = Date.now() - performance.now();
                    this._source = manageSource;
                }
                static async initialize(inputSource) {
                    if (BrowserPointerInputSource._exports == undefined) {
                        const browserExports = Runtime.WebAssemblyWindowWrapper.getAssemblyExports();
                        BrowserPointerInputSource._exports = browserExports.Uno.UI.Runtime.BrowserPointerInputSource;
                    }
                    const instance = new BrowserPointerInputSource(inputSource);
                    await instance.initializeManaged();
                    BrowserPointerInputSource._instance = instance;
                }
                static setPointerCapture(pointerId) {
                    // Capture disabled for now on skia for wasm
                    //document.body.setPointerCapture(pointerId);
                }
                static releasePointerCapture(pointerId) {
                    // Capture disabled for now on skia for wasm
                    //document.body.releasePointerCapture(pointerId);
                }
                async initializeManaged() {
                    if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                        await BrowserPointerInputSource._exports.OnInitializedAsync(this._source, this._bootTime);
                    }
                    else {
                        BrowserPointerInputSource._exports.OnInitialized(this._source, this._bootTime);
                    }
                    this.subscribePointerEvents(); // Subscribe only after the managed initialization is done
                }
                subscribePointerEvents() {
                    const element = document.body;
                    element.addEventListener("pointerover", this.onPointerEventReceived.bind(this), { capture: true });
                    element.addEventListener("pointerout", this.onPointerEventReceived.bind(this), { capture: true });
                    element.addEventListener("pointerdown", this.onPointerEventReceived.bind(this), { capture: true });
                    element.addEventListener("pointerup", this.onPointerEventReceived.bind(this), { capture: true });
                    //element.addEventListener("lostpointercapture", this.onPointerEventReceived.bind(this), { capture: true });
                    element.addEventListener("pointercancel", this.onPointerEventReceived.bind(this), { capture: true });
                    element.addEventListener("pointermove", this.onPointerEventReceived.bind(this), { capture: true, passive: false });
                    element.addEventListener("wheel", this.onPointerEventReceived.bind(this), { capture: true, passive: false });
                }
                // Retrieve and cache the native element host reference.
                // Refreshes if the node was detached or replaced (e.g., during hot reload).
                getNativeElementHostCached() {
                    if (this._nativeElementHost === null || this._nativeElementHost.isConnected === false) {
                        this._nativeElementHost = document.getElementById("uno-native-element-host");
                    }
                    return this._nativeElementHost;
                }
                // Returns true if the event originated from within the native host subtree.
                // Traverses regular DOM first, then crosses Shadow DOM boundaries when required.
                // Uses identity comparisons only; avoids selector matching, allocations, and redundant lookups.
                isEventFromNativeElementHost(eventTarget) {
                    const hostElement = this.getNativeElementHostCached();
                    if (hostElement === null) {
                        return false; // No host exists; nothing to filter.
                    }
                    let currentNode = eventTarget;
                    while (currentNode !== null) {
                        // Fast identity comparison.
                        if (currentNode === hostElement) {
                            return true;
                        }
                        // Normal DOM climb first (fastest path)
                        const parent = currentNode.parentNode;
                        if (parent) {
                            currentNode = parent;
                            continue;
                        }
                        // Only if parentNode is null, check for a shadow boundary.
                        const rootNode = currentNode.getRootNode();
                        // If we're inside a shadow root, jump to its host to continue traversal
                        if (rootNode instanceof ShadowRoot && rootNode.host) {
                            currentNode = rootNode.host; // cross shadow boundary
                            continue;
                        }
                        // Reached the top (Document or no further nodes)
                        break;
                    }
                    return false;
                }
                /**
                 * Returns the hosted element the event originated from - the direct child of #uno-native-element-host -
                 * together with the policy managed code registered for it. Resolution is by position in the tree and by
                 * element identity, never by reading an attribute off the event target: hosted HTML can carry any
                 * attribute it likes and must not be able to opt itself into a policy the app did not set.
                 */
                getNativeInputHost(eventTarget) {
                    const hostElement = this.getNativeElementHostCached();
                    if (hostElement === null) {
                        return null;
                    }
                    let currentNode = eventTarget;
                    while (currentNode !== null) {
                        if (currentNode instanceof HTMLElement && currentNode.parentNode === hostElement) {
                            const registration = Uno.UI.NativeElementHosting.BrowserHtmlElement.getInputPolicy(currentNode);
                            return registration === null
                                ? null
                                : {
                                    root: currentNode,
                                    policy: registration.policy === NativeElementInputPolicy.Negotiated
                                        ? NativeElementInputPolicy.Negotiated
                                        : NativeElementInputPolicy.NativeOnly,
                                    unoElementId: registration.unoElementId,
                                };
                        }
                        const parent = currentNode.parentNode;
                        if (parent) {
                            currentNode = parent;
                            continue;
                        }
                        const root = currentNode.getRootNode();
                        if (root instanceof ShadowRoot && root.host) {
                            currentNode = root.host;
                            continue;
                        }
                        break;
                    }
                    return null;
                }
                findScrollableElement(target, root) {
                    let current = target instanceof HTMLElement ? target : null;
                    while (current !== null) {
                        if (current instanceof HTMLIFrameElement) {
                            return null;
                        }
                        const style = window.getComputedStyle(current);
                        if ((style.overflowX === "auto" || style.overflowX === "scroll" || style.overflowY === "auto" || style.overflowY === "scroll")
                            && (current.scrollWidth > current.clientWidth || current.scrollHeight > current.clientHeight)) {
                            return current;
                        }
                        if (current === root) {
                            break;
                        }
                        current = current.parentElement;
                    }
                    return null;
                }
                applyNativeScrollDelta(gesture, horizontalDelta, verticalDelta, isIntermediate = true, isInertial = false) {
                    if (gesture.primaryAxis === "horizontal") {
                        verticalDelta = 0;
                    }
                    else if (gesture.primaryAxis === "vertical") {
                        horizontalDelta = 0;
                    }
                    let remainingHorizontalDelta = horizontalDelta;
                    let remainingVerticalDelta = verticalDelta;
                    // Non-scrollable native content has nothing to consume the gesture, so Uno takes it immediately.
                    if (!gesture.unoOwnsGesture && gesture.scrollTarget === null) {
                        gesture.unoOwnsGesture = true;
                    }
                    if (!gesture.unoOwnsGesture && gesture.scrollTarget !== null) {
                        const initialScrollLeft = gesture.scrollTarget.scrollLeft;
                        const initialScrollTop = gesture.scrollTarget.scrollTop;
                        const scrollRange = Math.max(gesture.scrollTarget.scrollWidth - gesture.scrollTarget.clientWidth, 0);
                        const maximumScrollTop = Math.max(gesture.scrollTarget.scrollHeight - gesture.scrollTarget.clientHeight, 0);
                        // In a right-to-left scroller scrollLeft runs from -scrollRange (fully scrolled) to 0, so the
                        // clamping bounds - not just the sign of the delta - depend on the direction.
                        const isRightToLeft = window.getComputedStyle(gesture.scrollTarget).direction === "rtl";
                        const minimumScrollLeft = isRightToLeft ? -scrollRange : 0;
                        const maximumScrollLeft = isRightToLeft ? 0 : scrollRange;
                        const requestedScrollLeft = initialScrollLeft + horizontalDelta;
                        const requestedScrollTop = initialScrollTop + verticalDelta;
                        const nextScrollLeft = Math.min(Math.max(requestedScrollLeft, minimumScrollLeft), maximumScrollLeft);
                        const nextScrollTop = Math.min(Math.max(requestedScrollTop, 0), maximumScrollTop);
                        gesture.scrollTarget.scrollLeft = nextScrollLeft;
                        gesture.scrollTarget.scrollTop = nextScrollTop;
                        // Do not use the observed scroll offset to calculate residual input: browsers may
                        // round it. That would incorrectly hand a fractional drag to Uno before the
                        // native scroller reaches an actual boundary.
                        remainingHorizontalDelta = requestedScrollLeft - nextScrollLeft;
                        remainingVerticalDelta = requestedScrollTop - nextScrollTop;
                        if (Math.abs(remainingHorizontalDelta) > 0.01 || Math.abs(remainingVerticalDelta) > 0.01) {
                            gesture.unoOwnsGesture = true;
                        }
                    }
                    if (gesture.unoOwnsGesture) {
                        if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                            return this.postNativeScrollDelta(gesture, remainingHorizontalDelta, remainingVerticalDelta, isIntermediate, isInertial);
                        }
                        return BrowserPointerInputSource._exports.OnNativeScrollDelta(gesture.unoElementId, remainingHorizontalDelta, remainingVerticalDelta, isIntermediate, isInertial);
                    }
                    return remainingHorizontalDelta !== horizontalDelta || remainingVerticalDelta !== verticalDelta;
                }
                // WASM-MT only: the managed answer to a scroll delta arrives after the event handler has returned,
                // so postNativeScrollDelta stands in the answer given to the previous delta.
                postNativeScrollDelta(gesture, horizontalDelta, verticalDelta, isIntermediate, isInertial) {
                    const elementId = gesture.unoElementId;
                    const axis = gesture.primaryAxis;
                    const sign = Math.sign(Math.abs(horizontalDelta) > Math.abs(verticalDelta) ? horizontalDelta : verticalDelta);
                    const timestamp = performance.now();
                    // Another element, axis or direction is another stream: a boundary reached scrolling one way must
                    // not suppress the first delta going back the other way.
                    const isSameStream = this._hasNativeScrollAnswer
                        && this._lastNativeScrollElementId === elementId
                        && this._lastNativeScrollAxis === axis
                        && this._lastNativeScrollSign === sign
                        && timestamp - this._lastNativeScrollAnswerTimestamp <= BrowserPointerInputSource.nativeScrollAnswerLifetime;
                    if (!isSameStream) {
                        this._hasNativeScrollAnswer = true;
                        this._lastNativeScrollElementId = elementId;
                        this._lastNativeScrollAxis = axis;
                        this._lastNativeScrollSign = sign;
                        this._lastNativeScrollAccepted = true;
                    }
                    // Every delta keeps the stream alive, so a continuous scroll never expires mid-gesture.
                    this._lastNativeScrollAnswerTimestamp = timestamp;
                    BrowserPointerInputSource._exports.OnNativeScrollDeltaAsync(elementId, horizontalDelta, verticalDelta, isIntermediate, isInertial)
                        .then((result) => {
                        // The stream may have ended or turned around while this delta was in flight.
                        if (this._hasNativeScrollAnswer
                            && this._lastNativeScrollElementId === elementId
                            && this._lastNativeScrollAxis === axis
                            && this._lastNativeScrollSign === sign) {
                            this._lastNativeScrollAccepted = result;
                            this._lastNativeScrollAnswerTimestamp = performance.now();
                        }
                    })
                        .catch((e) => console.warn(`Failed to apply negotiated native scroll: ${e}`));
                    return this._lastNativeScrollAccepted;
                }
                cancelNativeScrollInertia() {
                    this._nativeScrollInertiaSession++;
                    if (this._nativeScrollInertiaFrame !== null) {
                        cancelAnimationFrame(this._nativeScrollInertiaFrame);
                        this._nativeScrollInertiaFrame = null;
                        if (this._nativeScrollInertiaGesture !== null) {
                            this.completeNativeScroll(this._nativeScrollInertiaGesture);
                        }
                    }
                    this._nativeScrollInertiaGesture = null;
                }
                /** Public entry point so a detached element cannot leave a fling running against it. */
                static cancelNativeScrollInertiaFor(elementId) {
                    var _a;
                    const instance = BrowserPointerInputSource._instance;
                    if (instance !== null && ((_a = instance._nativeScrollInertiaGesture) === null || _a === void 0 ? void 0 : _a.root.id) === elementId) {
                        instance.cancelNativeScrollInertia();
                    }
                }
                /**
                 * Closes a chained scroll sequence so the ScrollViewers see a final non-intermediate view change.
                 * Every delta during a drag or fling is reported as intermediate; without this, consumers that treat
                 * IsIntermediate=false as "the scroll ended" would never observe the end.
                 */
                completeNativeScroll(gesture) {
                    if (!gesture.unoOwnsGesture) {
                        return;
                    }
                    this._hasNativeScrollAnswer = false;
                    try {
                        if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                            BrowserPointerInputSource._exports.OnNativeScrollCompletedAsync(gesture.unoElementId)
                                .catch((e) => console.warn(`Failed to complete negotiated native scroll: ${e}`));
                        }
                        else {
                            BrowserPointerInputSource._exports.OnNativeScrollCompleted(gesture.unoElementId);
                        }
                    }
                    catch (e) {
                        console.warn(`Failed to complete negotiated native scroll: ${e}`);
                    }
                }
                startNativeScrollInertia(gesture) {
                    const minimumVelocity = 0.01;
                    if (Math.abs(gesture.velocityX) < minimumVelocity && Math.abs(gesture.velocityY) < minimumVelocity) {
                        return;
                    }
                    this.cancelNativeScrollInertia();
                    const session = this._nativeScrollInertiaSession;
                    this._nativeScrollInertiaGesture = gesture;
                    let lastTimestamp = performance.now();
                    const stop = () => {
                        this._nativeScrollInertiaFrame = null;
                        this._nativeScrollInertiaGesture = null;
                        this.completeNativeScroll(gesture);
                    };
                    const step = (timestamp) => {
                        if (session !== this._nativeScrollInertiaSession) {
                            return;
                        }
                        // The element can be removed or the app torn down mid-fling; keep flinging only what is
                        // still on screen.
                        if (!gesture.root.isConnected) {
                            stop();
                            return;
                        }
                        const elapsed = Math.min(timestamp - lastTimestamp, 64);
                        lastTimestamp = timestamp;
                        gesture.velocityX *= Math.pow(0.95, elapsed / (1000 / 60));
                        gesture.velocityY *= Math.pow(0.95, elapsed / (1000 / 60));
                        if (Math.abs(gesture.velocityX) < minimumVelocity && Math.abs(gesture.velocityY) < minimumVelocity) {
                            stop();
                            return;
                        }
                        try {
                            // isInertial lets the managed side honor ScrollViewer.IsScrollInertiaEnabled: a delta refused
                            // there stops the fling, while the native scrollTarget keeps its own momentum until then.
                            if (this.applyNativeScrollDelta(gesture, gesture.velocityX * elapsed, gesture.velocityY * elapsed, /* isIntermediate */ true, /* isInertial */ true)) {
                                this._nativeScrollInertiaFrame = requestAnimationFrame(step);
                            }
                            else {
                                stop();
                            }
                        }
                        catch (e) {
                            console.warn(`Failed to apply negotiated native scroll inertia: ${e}`);
                            stop();
                        }
                    };
                    this._nativeScrollInertiaFrame = requestAnimationFrame(step);
                }
                tryHandleNegotiatedNativeInput(evt) {
                    const host = this.getNativeInputHost(evt.target);
                    if (host === null || host.policy === NativeElementInputPolicy.NativeOnly) {
                        return false;
                    }
                    const root = host.root;
                    if (evt.target instanceof Element && evt.target.closest(BrowserPointerInputSource.nativeInputSelector) !== null) {
                        return false;
                    }
                    if (evt instanceof WheelEvent) {
                        // Ctrl+wheel is browser zoom, not scroll - leave it to the normal pipeline, which already
                        // carves it out when BrowserInputHelper.isBrowserZoomEnabled.
                        if (evt.ctrlKey && Runtime.BrowserInputHelper.isBrowserZoomEnabled) {
                            return false;
                        }
                        // A wheel burst is not a touch gesture, but it still supersedes a fling that is still running.
                        this.cancelNativeScrollInertia();
                        const gesture = {
                            pointerId: 0,
                            root,
                            unoElementId: host.unoElementId,
                            scrollTarget: this.findScrollableElement(evt.target, root),
                            startX: evt.clientX,
                            startY: evt.clientY,
                            lastX: evt.clientX,
                            lastY: evt.clientY,
                            lastTimestamp: evt.timeStamp,
                            velocityX: 0,
                            velocityY: 0,
                            started: true,
                            primaryAxis: Math.abs(evt.deltaX) > Math.abs(evt.deltaY) ? "horizontal" : "vertical",
                            unoOwnsGesture: false,
                        };
                        const didScroll = this.applyNativeScrollDelta(gesture, evt.deltaX, evt.deltaY);
                        if (didScroll) {
                            evt.preventDefault();
                        }
                        return true;
                    }
                    if (evt.pointerType !== "touch" && evt.pointerType !== "pen") {
                        return false;
                    }
                    if (evt.type === "pointerdown") {
                        if (this._nativeScrollGesture !== null && this._nativeScrollGesture.pointerId !== evt.pointerId) {
                            // A second finger means a multi-touch gesture (pinch/zoom) which this negotiation does not
                            // arbitrate. Drop our single-pointer gesture and leave the whole interaction to the browser,
                            // which still has pinch-zoom available (see the touch-action rule in uno.css).
                            this.completeNativeScroll(this._nativeScrollGesture);
                            this._nativeScrollGesture = null;
                            return false;
                        }
                        this.cancelNativeScrollInertia();
                        this._nativeScrollGesture = {
                            pointerId: evt.pointerId,
                            root,
                            unoElementId: host.unoElementId,
                            scrollTarget: this.findScrollableElement(evt.target, root),
                            startX: evt.clientX,
                            startY: evt.clientY,
                            lastX: evt.clientX,
                            lastY: evt.clientY,
                            lastTimestamp: evt.timeStamp,
                            velocityX: 0,
                            velocityY: 0,
                            started: false,
                            primaryAxis: null,
                            unoOwnsGesture: false,
                        };
                        return true;
                    }
                    const gesture = this._nativeScrollGesture;
                    if (gesture === null || gesture.pointerId !== evt.pointerId) {
                        return true;
                    }
                    if (evt.type === "pointercancel") {
                        this._nativeScrollGesture = null;
                        this.completeNativeScroll(gesture);
                        return true;
                    }
                    if (evt.type === "pointermove") {
                        let horizontalDelta = gesture.lastX - evt.clientX;
                        let verticalDelta = gesture.lastY - evt.clientY;
                        if (!gesture.started) {
                            if (Math.hypot(evt.clientX - gesture.startX, evt.clientY - gesture.startY) < 8) {
                                gesture.lastX = evt.clientX;
                                gesture.lastY = evt.clientY;
                                gesture.lastTimestamp = evt.timeStamp;
                                return true;
                            }
                            gesture.started = true;
                            horizontalDelta = gesture.startX - evt.clientX;
                            verticalDelta = gesture.startY - evt.clientY;
                            gesture.primaryAxis = Math.abs(horizontalDelta) > Math.abs(verticalDelta) ? "horizontal" : "vertical";
                        }
                        const elapsed = Math.max(evt.timeStamp - gesture.lastTimestamp, 1);
                        gesture.velocityX = gesture.velocityX * 0.7 + horizontalDelta / elapsed * 0.3;
                        gesture.velocityY = gesture.velocityY * 0.7 + verticalDelta / elapsed * 0.3;
                        gesture.lastX = evt.clientX;
                        gesture.lastY = evt.clientY;
                        gesture.lastTimestamp = evt.timeStamp;
                        this.applyNativeScrollDelta(gesture, horizontalDelta, verticalDelta);
                        evt.preventDefault();
                        return true;
                    }
                    if (evt.type === "pointerup") {
                        this._nativeScrollGesture = null;
                        // startNativeScrollInertia reports the completion itself once the fling decays, so only close
                        // the sequence here when no fling is taking over.
                        if (gesture.started) {
                            this.startNativeScrollInertia(gesture);
                            if (this._nativeScrollInertiaGesture === null) {
                                this.completeNativeScroll(gesture);
                            }
                        }
                        else {
                            this.completeNativeScroll(gesture);
                        }
                    }
                    return true;
                }
                onPointerEventReceived(evt) {
                    var _a;
                    let id = (_a = evt.target) === null || _a === void 0 ? void 0 : _a.id;
                    if (id === "uno-enable-accessibility") {
                        // We have a div to enable accessibility (see enableA11y in WebAssemblyWindowWrapper).
                        // Pressing space on keyboard to click it will trigger pointer event which we want to ignore.
                        return;
                    }
                    if (this.isEventFromNativeElementHost(evt.target)) {
                        if (this.tryHandleNegotiatedNativeInput(evt)) {
                            return;
                        }
                        // Events from the native host are handled by the native control directly.
                        // We don't want to interfere with them.
                        return;
                    }
                    const event = BrowserPointerInputSource.toHtmlPointerEvent(evt.type);
                    let pointerId, pointerType, pressure;
                    let wheelDeltaX, wheelDeltaY;
                    if (evt instanceof WheelEvent) {
                        pointerId = evt.mozInputSource ? 0 : 1; // Try to match the mouse pointer ID 0 for FF, 1 for others
                        pointerType = PointerDeviceType.Mouse;
                        pressure = 0.5; // like WinUI
                        wheelDeltaX = evt.deltaX;
                        wheelDeltaY = evt.deltaY;
                        switch (evt.deltaMode) {
                            case WheelEvent.DOM_DELTA_LINE: // Actually this is supported only by FF
                                const lineSize = BrowserPointerInputSource.wheelLineSize;
                                wheelDeltaX *= lineSize;
                                wheelDeltaY *= lineSize;
                                break;
                            case WheelEvent.DOM_DELTA_PAGE:
                                wheelDeltaX *= document.documentElement.clientWidth;
                                wheelDeltaY *= document.documentElement.clientHeight;
                                break;
                        }
                    }
                    else {
                        pointerId = evt.pointerId;
                        pointerType = BrowserPointerInputSource.toPointerDeviceType(evt.pointerType);
                        pressure = evt.pressure;
                        wheelDeltaX = 0;
                        wheelDeltaY = 0;
                    }
                    if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                        BrowserPointerInputSource._exports.OnNativeEventAsync(this._source, event, evt.timeStamp, pointerType, pointerId, evt.clientX, evt.clientY, evt.ctrlKey, evt.shiftKey, evt.buttons, evt.button, pressure, wheelDeltaX, wheelDeltaY, evt.relatedTarget !== null);
                        // preventDefault() is called regardless of the result, because we cannot wait for the C# result.
                        const isZooming = Runtime.BrowserInputHelper.isBrowserZoomEnabled && evt instanceof WheelEvent && evt.ctrlKey;
                        if (!isZooming) {
                            evt.preventDefault();
                        }
                        return;
                    }
                    const result = BrowserPointerInputSource._exports.OnNativeEvent(this._source, event, //byte @event, // ONE of NativePointerEvent
                    evt.timeStamp, //double timestamp,
                    pointerType, //int deviceType, // ONE of _PointerDeviceType
                    pointerId, //double pointerId, // Warning: This is a Number in JS, and it might be negative on safari for iOS
                    evt.clientX, //double x,
                    evt.clientY, //double y,
                    evt.ctrlKey, //bool ctrl,
                    evt.shiftKey, //bool shift,
                    evt.buttons, //int buttons,
                    evt.button, //int buttonUpdate,
                    pressure, //double pressure,
                    wheelDeltaX, //double wheelDeltaX,
                    wheelDeltaY, //double wheelDeltaY,
                    evt.relatedTarget !== null //bool hasRelatedTarget)
                    );
                    // pointer events may have some side effects (like changing focus or opening a context menu on right clicking)
                    // We blanket-disable all the native behaviour so we don't have to whack-a-mole all the edge cases.
                    // We only allow wheel events with ctrl key pressed to allow zooming in/out when BrowserInputHelper.isBrowserZoomEnabled is true.
                    const isZooming = Runtime.BrowserInputHelper.isBrowserZoomEnabled && evt instanceof WheelEvent && evt.ctrlKey;
                    if (result == HtmlEventDispatchResult.PreventDefault ||
                        !isZooming) {
                        evt.preventDefault();
                    }
                }
                static get wheelLineSize() {
                    // In web browsers, scroll might happen by pixels, line or page.
                    // But WinUI works only with pixels, so we have to convert it before send the value to the managed code.
                    // The issue is that there is no easy way get the "size of a line", instead we have to determine the CSS "line-height"
                    // defined in the browser settings. 
                    // https://stackoverflow.com/questions/20110224/what-is-the-height-of-a-line-in-a-wheel-event-deltamode-dom-delta-line
                    if (this._wheelLineSize == undefined) {
                        const el = document.createElement("div");
                        el.style.fontSize = "initial";
                        el.style.display = "none";
                        document.body.appendChild(el);
                        const fontSize = window.getComputedStyle(el).fontSize;
                        document.body.removeChild(el);
                        this._wheelLineSize = fontSize ? parseInt(fontSize) : 16; /* 16 = The current common default font size */
                        // Based on observations, even if the event reports 3 lines (the settings of windows),
                        // the browser will actually scroll of about 6 lines of text.
                        this._wheelLineSize *= 2.0;
                    }
                    return this._wheelLineSize;
                }
                //#endregion
                //#region Helpers
                static toHtmlPointerEvent(eventName) {
                    switch (eventName) {
                        case "pointerover":
                            return HtmlPointerEvent.pointerover;
                        case "pointerout":
                            return HtmlPointerEvent.pointerout;
                        case "pointerdown":
                            return HtmlPointerEvent.pointerdown;
                        case "pointerup":
                            return HtmlPointerEvent.pointerup;
                        case "pointercancel":
                            return HtmlPointerEvent.pointercancel;
                        case "pointermove":
                            return HtmlPointerEvent.pointermove;
                        case "wheel":
                            return HtmlPointerEvent.wheel;
                        default:
                            return undefined;
                    }
                }
                static toPointerDeviceType(type) {
                    switch (type) {
                        case "touch":
                            return PointerDeviceType.Touch;
                        case "pen":
                            // Note: As of 2019-11-28, once pen pressed events pressed/move/released are reported as TOUCH on Firefox
                            //		 https://bugzilla.mozilla.org/show_bug.cgi?id=1449660
                            return PointerDeviceType.Pen;
                        case "mouse":
                        default:
                            return PointerDeviceType.Mouse;
                    }
                }
            }
            BrowserPointerInputSource._instance = null;
            // Mirrors the exclusions in uno.css: these keep their native touch-action, so the browser still pans
            // and selects in them. A gesture anywhere inside one stays entirely native - negotiating it here as
            // well would apply the browser's own panning a second time. Iframes are in the list because pointer
            // events do not cross the frame boundary: the embedded document stays native-only until it explicitly
            // registers a bridge capable of reporting its scroll residual.
            BrowserPointerInputSource.nativeInputSelector = "input, textarea, select, iframe, [contenteditable]";
            // A stream quiet for longer than this is treated as new.
            BrowserPointerInputSource.nativeScrollAnswerLifetime = 200;
            //#region WheelLineSize
            BrowserPointerInputSource._wheelLineSize = undefined;
            Runtime.BrowserPointerInputSource = BrowserPointerInputSource;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            class BrowserRenderer {
                constructor(managedHandle, canvas) {
                    this.canvas = canvas;
                    this.managedHandle = managedHandle;
                    const skiaSharpExports = Runtime.WebAssemblyWindowWrapper.getAssemblyExports();
                    if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                        this.requestRender = () => skiaSharpExports.Uno.UI.Runtime.BrowserRenderer.RenderFrameAsync(this.managedHandle);
                    }
                    else {
                        this.requestRender = () => skiaSharpExports.Uno.UI.Runtime.BrowserRenderer.RenderFrame(this.managedHandle);
                        this.setCanvasSize();
                        window.addEventListener("resize", x => this.setCanvasSize());
                    }
                }
                static createInstance(managedHandle, canvasId) {
                    if (!canvasId)
                        throw 'No <canvas> element or ID was provided';
                    const canvas = document.getElementById(canvasId);
                    if (!canvas)
                        throw `No <canvas> with id ${canvasId} was found`;
                    return new BrowserRenderer(managedHandle, canvas);
                }
                setCanvasSize() {
                    var scale = window.devicePixelRatio || 1;
                    var rect = document.documentElement.getBoundingClientRect();
                    var width = rect.width;
                    var height = rect.height;
                    var w = width * scale;
                    var h = height * scale;
                    if (this.canvas.width !== w)
                        this.canvas.width = w;
                    if (this.canvas.height !== h)
                        this.canvas.height = h;
                    // We request to repaint on the next frame. Without this, the first frame after resizing the window will be
                    // blank and will cause a flickering effect when you drag the window's border to resize.
                    // See also https://github.com/unoplatform/uno-private/issues/902.
                    BrowserRenderer.invalidate(this);
                }
                static invalidate(instance) {
                    window.requestAnimationFrame(() => {
                        instance.requestRender();
                    });
                }
            }
            Runtime.BrowserRenderer = BrowserRenderer;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            // Helper for creating emscripten-managed WebGL contexts (window.GL) with a WebGL 1.0
            // fallback, used by WebGlBrowserRenderer (the onscreen Skia render surface).
            class EmscriptenWebGL {
                static assertGL() {
                    const anyGL = window.GL;
                    if (!anyGL || typeof anyGL.createContext !== "function") {
                        throw "Emscripten GL module (window.GL) is unavailable";
                    }
                    return anyGL;
                }
                // attributeOverrides adjusts the defaults per call site (e.g. antialias for the onscreen Skia surface).
                static createContext(canvas, attributeOverrides = {}) {
                    const anyGL = EmscriptenWebGL.assertGL();
                    const contextAttributes = Object.assign({ alpha: 1, depth: 1, stencil: 8, antialias: 0, premultipliedAlpha: 1, preserveDrawingBuffer: 0, preferLowPowerToHighPerformance: 0, failIfMajorPerformanceCaveat: 0, majorVersion: 2, minorVersion: 0, enableExtensionsByDefault: 1, explicitSwapControl: 0, renderViaOffscreenBackBuffer: 0 }, attributeOverrides);
                    let ctx = anyGL.createContext(canvas, contextAttributes);
                    if (!ctx && contextAttributes.majorVersion > 1) {
                        console.warn("EmscriptenWebGL: falling back to WebGL 1.0");
                        contextAttributes.majorVersion = 1;
                        contextAttributes.minorVersion = 0;
                        ctx = anyGL.createContext(canvas, contextAttributes);
                    }
                    return ctx;
                }
            }
            Runtime.EmscriptenWebGL = EmscriptenWebGL;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            /**
             * Modal focus trap for ContentDialog and modal overlays.
             * Manages aria-hidden on background, Tab/Shift+Tab wrapping,
             * nested modal support, and focus restoration on close.
             */
            class FocusTrap {
                /**
                 * Activates a focus trap for a modal dialog.
                 * Hides background elements and starts Tab wrapping.
                 */
                static activateFocusTrap(modalHandle, triggerHandle, focusableHandles) {
                    const parentState = FocusTrap.activeTrap;
                    // Hide all semantic elements outside the modal
                    const semanticsRoot = document.getElementById("uno-semantics-root");
                    const modalElement = document.getElementById(`uno-semantics-${modalHandle}`);
                    const hiddenElements = [];
                    if (semanticsRoot && modalElement) {
                        const allElements = semanticsRoot.querySelectorAll("[id^='uno-semantics-']");
                        allElements.forEach((el) => {
                            if (el !== modalElement && !modalElement.contains(el)) {
                                hiddenElements.push({
                                    element: el,
                                    originalAriaHidden: el.getAttribute("aria-hidden"),
                                    originalTabIndex: el.getAttribute("tabindex")
                                });
                                el.setAttribute("aria-hidden", "true");
                                el.setAttribute("tabindex", "-1");
                            }
                        });
                    }
                    // Set role="dialog" on modal element
                    if (modalElement) {
                        modalElement.setAttribute("role", "dialog");
                        modalElement.setAttribute("aria-modal", "true");
                    }
                    // Create keydown handler for Tab wrapping.
                    // Use capture phase so user code cannot stopPropagation() to escape the trap.
                    const keydownHandler = (e) => {
                        if (e.key === "Tab") {
                            const wrapped = FocusTrap.handleTrapTab(modalHandle, e.shiftKey);
                            if (wrapped) {
                                e.preventDefault();
                            }
                        }
                    };
                    document.addEventListener("keydown", keydownHandler, true);
                    FocusTrap.activeTrap = {
                        modalHandle,
                        triggerHandle,
                        focusableHandles,
                        hiddenElements,
                        keydownHandler,
                        parentState
                    };
                    // Focus the first focusable element in the modal
                    if (focusableHandles.length > 0) {
                        const firstElement = document.getElementById(`uno-semantics-${focusableHandles[0]}`);
                        if (firstElement) {
                            Runtime.Accessibility.focusNode(firstElement, false);
                        }
                    }
                }
                /**
                 * Deactivates the focus trap for a modal dialog.
                 * Restores background elements and focus.
                 */
                static deactivateFocusTrap(modalHandle) {
                    var _a;
                    const trap = FocusTrap.activeTrap;
                    if (!trap) {
                        return;
                    }
                    // Handle out-of-order deactivation: if the requested modal is not
                    // the topmost, walk the parent chain to find and remove it.
                    if (trap.modalHandle !== modalHandle) {
                        let current = trap;
                        while (current) {
                            if (((_a = current.parentState) === null || _a === void 0 ? void 0 : _a.modalHandle) === modalHandle) {
                                const target = current.parentState;
                                document.removeEventListener("keydown", target.keydownHandler, true);
                                FocusTrap.restoreHiddenElements(target);
                                FocusTrap.removeDialogRole(target.modalHandle);
                                // Splice out of linked list
                                current.parentState = target.parentState;
                                return;
                            }
                            current = current.parentState;
                        }
                        return;
                    }
                    // Remove keydown handler (must match capture phase used in activate)
                    document.removeEventListener("keydown", trap.keydownHandler, true);
                    // Restore hidden elements
                    FocusTrap.restoreHiddenElements(trap);
                    // Remove dialog role
                    FocusTrap.removeDialogRole(modalHandle);
                    // Reactivate parent trap or clear
                    FocusTrap.activeTrap = trap.parentState;
                    // Restore focus to trigger element, with fallback to parent trap or body
                    if (trap.triggerHandle) {
                        const triggerElement = document.getElementById(`uno-semantics-${trap.triggerHandle}`);
                        if (triggerElement) {
                            Runtime.Accessibility.focusNode(triggerElement, false);
                        }
                        else if (trap.parentState && trap.parentState.focusableHandles.length > 0) {
                            const fallback = document.getElementById(`uno-semantics-${trap.parentState.focusableHandles[0]}`);
                            if (fallback) {
                                Runtime.Accessibility.focusNode(fallback, false);
                            }
                        }
                    }
                }
                /**
                 * Updates the focusable children within a modal.
                 */
                static updateFocusTrapChildren(modalHandle, focusableHandles) {
                    if (FocusTrap.activeTrap && FocusTrap.activeTrap.modalHandle === modalHandle) {
                        FocusTrap.activeTrap.focusableHandles = focusableHandles;
                    }
                }
                /**
                 * Handles Tab/Shift+Tab within a focus trap.
                 * Returns true if focus was wrapped.
                 */
                static handleTrapTab(modalHandle, shiftKey) {
                    const trap = FocusTrap.activeTrap;
                    if (!trap || trap.modalHandle !== modalHandle || trap.focusableHandles.length === 0) {
                        return false;
                    }
                    // Focus on a part of a split button is focus on its node.
                    const focused = document.activeElement;
                    const activeElement = focused instanceof HTMLElement && focused.dataset.unoSplitPart
                        ? focused.parentElement
                        : focused;
                    const handles = trap.focusableHandles;
                    // Find current position in focusable list
                    let currentIndex = -1;
                    for (let i = 0; i < handles.length; i++) {
                        if ((activeElement === null || activeElement === void 0 ? void 0 : activeElement.id) === `uno-semantics-${handles[i]}`) {
                            currentIndex = i;
                            break;
                        }
                    }
                    if (shiftKey) {
                        // Shift+Tab: wrap from first to last
                        if (currentIndex <= 0) {
                            const lastElement = document.getElementById(`uno-semantics-${handles[handles.length - 1]}`);
                            if (lastElement) {
                                Runtime.Accessibility.focusNode(lastElement, false);
                                return true;
                            }
                        }
                    }
                    else {
                        // Tab: wrap from last to first
                        if (currentIndex >= handles.length - 1) {
                            const firstElement = document.getElementById(`uno-semantics-${handles[0]}`);
                            if (firstElement) {
                                Runtime.Accessibility.focusNode(firstElement, false);
                                return true;
                            }
                        }
                    }
                    return false;
                }
                /**
                 * Returns whether a focus trap is currently active.
                 */
                static isFocusTrapActive() {
                    return FocusTrap.activeTrap !== null;
                }
                /**
                 * Returns the handle of the active modal, or 0 if no trap is active.
                 */
                static getActiveTrapHandle() {
                    var _a, _b;
                    return (_b = (_a = FocusTrap.activeTrap) === null || _a === void 0 ? void 0 : _a.modalHandle) !== null && _b !== void 0 ? _b : 0;
                }
                static restoreHiddenElements(trap) {
                    for (const item of trap.hiddenElements) {
                        if (item.originalAriaHidden !== null) {
                            item.element.setAttribute("aria-hidden", item.originalAriaHidden);
                        }
                        else {
                            item.element.removeAttribute("aria-hidden");
                        }
                        if (item.originalTabIndex !== null) {
                            item.element.setAttribute("tabindex", item.originalTabIndex);
                        }
                        else {
                            item.element.removeAttribute("tabindex");
                        }
                    }
                }
                static removeDialogRole(modalHandle) {
                    const modalElement = document.getElementById(`uno-semantics-${modalHandle}`);
                    if (modalElement) {
                        modalElement.removeAttribute("role");
                        modalElement.removeAttribute("aria-modal");
                    }
                }
            }
            FocusTrap.activeTrap = null;
            Runtime.FocusTrap = FocusTrap;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            class ImageLoader {
                static createWorker() {
                    ImageLoader.workerCount++;
                    const worker = new Worker(ImageLoader.workerScriptUrl);
                    const listener = (ev) => {
                        const promiseResolver = ImageLoader.pendingPromiseResolvers.get(ev.data.seqNo);
                        ImageLoader.pendingPromiseResolvers.delete(ev.data.seqNo);
                        promiseResolver(ev.data.response);
                        if (ImageLoader.pendingJobs.length == 0) {
                            ImageLoader.availableWorkers.push(worker);
                        }
                        else {
                            const job = ImageLoader.pendingJobs.pop();
                            window.setImmediate(() => job(worker));
                        }
                    };
                    worker.addEventListener("message", listener);
                    return worker;
                }
                static loadFromArray(array) {
                    const seqNo = ++ImageLoader.sequenceNumber;
                    return new Promise((resolve) => {
                        ImageLoader.pendingPromiseResolvers.set(seqNo, resolve);
                        if (ImageLoader.availableWorkers.length != 0) {
                            ImageLoader.availableWorkers.pop().postMessage([array, seqNo], [array.buffer]);
                        }
                        else if (ImageLoader.workerCount < ImageLoader.maxWorkers) {
                            ImageLoader.createWorker().postMessage([array, seqNo], [array.buffer]);
                        }
                        else {
                            ImageLoader.pendingJobs.push(worker => worker.postMessage([array, seqNo], [array.buffer]));
                        }
                    });
                }
            }
            ImageLoader.workerScriptUrl = URL.createObjectURL(new Blob([`
const offscreenCanvas = new OffscreenCanvas(0, 0);
const context = offscreenCanvas.getContext("2d", { willReadFrequently: true });
const readPixels = async (array) => {
	const imageBitmap = await createImageBitmap(new Blob([array]), { premultiplyAlpha: "premultiply" });
	try {
		offscreenCanvas.width = imageBitmap.width;
		offscreenCanvas.height = imageBitmap.height;
		context.drawImage(imageBitmap, 0, 0);
		return context.getImageData(0, 0, imageBitmap.width, imageBitmap.height);
	} finally {
		// Workers live as long as the app: without this, each one keeps the last image's pixels in its
		// canvas (until the next decode resizes it) and in the bitmap (until the worker's own GC).
		imageBitmap.close();
		offscreenCanvas.width = 0;
		offscreenCanvas.height = 0;
	}
};
onmessage = async (e) => {
	const [array, seqNo] = e.data;
	try {
		const imageData = await readPixels(array);

		// Due to a bug in Skia on WASM, we need the pixels to be
		// alpha-premultiplied because using SKAlphaType.Unpremul is not working
		// correctly (see also https://github.com/unoplatform/uno/issues/20727),
		// so we multiply the RGB values by the alpha by hand instead.
		// This is somehow a LOT faster than doing it with webgl in a fragment shader
		const buffer = imageData.data;
		for (let i = 0; i < buffer.byteLength; i += 4) {
			const a = buffer[i + 3];
			buffer[i] = (buffer[i] * a) / 255;
			buffer[i + 1] = (buffer[i + 1] * a) / 255;
			buffer[i + 2] = (buffer[i + 2] * a) / 255;
		}
		postMessage({
			seqNo: seqNo,
			response: {
				error: null,
				bytes: new Uint8Array(imageData.data.buffer), // does not copy
				width: imageData.width,
				height: imageData.height
			}
		},
		[imageData.data.buffer]);
	} catch (e) {
		postMessage({seqNo: seqNo, response: { error: e.toString() }});
	}
};`], { type: 'application/javascript' }));
            // Workers are created on demand, up to one per logical processor: each one is an isolate with its own heap
            // and canvas, so creating them all up front costs every app memory whether or not it decodes an image.
            ImageLoader.maxWorkers = Math.max(1, navigator.hardwareConcurrency || 1);
            ImageLoader.workerCount = 0;
            ImageLoader.availableWorkers = [];
            ImageLoader.pendingJobs = new Array();
            ImageLoader.sequenceNumber = 0;
            ImageLoader.pendingPromiseResolvers = new Map();
            Runtime.ImageLoader = ImageLoader;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            /**
             * Live Region Manager for screen reader announcements.
             * Creates polite and assertive aria-live divs and manages content updates
             * with two-tier rate limiting (debounce + sustained throttle).
             */
            class LiveRegion {
                /**
                 * Initializes the live region elements.
                 * Called during accessibility activation.
                 */
                static initialize() {
                    const container = document.getElementById("uno-body");
                    if (!container) {
                        return;
                    }
                    // Create polite live region
                    LiveRegion.politeRegion = document.createElement("div");
                    LiveRegion.politeRegion.id = "uno-live-region-polite";
                    LiveRegion.politeRegion.setAttribute("aria-live", "polite");
                    LiveRegion.politeRegion.setAttribute("aria-atomic", "true");
                    LiveRegion.politeRegion.style.position = "absolute";
                    LiveRegion.politeRegion.style.width = "1px";
                    LiveRegion.politeRegion.style.height = "1px";
                    LiveRegion.politeRegion.style.overflow = "hidden";
                    LiveRegion.politeRegion.style.clip = "rect(0, 0, 0, 0)";
                    LiveRegion.politeRegion.style.whiteSpace = "nowrap";
                    LiveRegion.applyLangDir(LiveRegion.politeRegion);
                    container.appendChild(LiveRegion.politeRegion);
                    // Create assertive live region
                    LiveRegion.assertiveRegion = document.createElement("div");
                    LiveRegion.assertiveRegion.id = "uno-live-region-assertive";
                    LiveRegion.assertiveRegion.setAttribute("aria-live", "assertive");
                    LiveRegion.assertiveRegion.setAttribute("aria-atomic", "true");
                    LiveRegion.assertiveRegion.style.position = "absolute";
                    LiveRegion.assertiveRegion.style.width = "1px";
                    LiveRegion.assertiveRegion.style.height = "1px";
                    LiveRegion.assertiveRegion.style.overflow = "hidden";
                    LiveRegion.assertiveRegion.style.clip = "rect(0, 0, 0, 0)";
                    LiveRegion.assertiveRegion.style.whiteSpace = "nowrap";
                    LiveRegion.applyLangDir(LiveRegion.assertiveRegion);
                    container.appendChild(LiveRegion.assertiveRegion);
                }
                /**
                 * Updates live region content. Called from C# after rate limiting.
                 * @param handle - Element handle (unused, reserved for future per-element regions)
                 * @param content - Text content to announce
                 * @param liveSetting - 0=Off, 1=Polite, 2=Assertive
                 */
                static updateLiveRegionContent(handle, content, liveSetting) {
                    const region = liveSetting === 2 ? LiveRegion.assertiveRegion : LiveRegion.politeRegion;
                    if (!region) {
                        return;
                    }
                    // Clear and re-set to trigger screen reader announcement.
                    // Use setTimeout(0) instead of requestAnimationFrame to ensure the DOM
                    // mutation crosses a task boundary — some screen readers (NVDA, JAWS) require
                    // this to detect the change and announce the new content.
                    region.textContent = "";
                    setTimeout(() => {
                        region.textContent = content;
                    }, 0);
                }
                /**
                 * Removes the live region elements. Called when accessibility is disabled.
                 */
                static teardown() {
                    var _a, _b;
                    (_a = LiveRegion.politeRegion) === null || _a === void 0 ? void 0 : _a.remove();
                    (_b = LiveRegion.assertiveRegion) === null || _b === void 0 ? void 0 : _b.remove();
                }
                /**
                 * Clears any pending content from both live regions.
                 */
                static clearPendingAnnouncements() {
                    if (LiveRegion.politeRegion) {
                        LiveRegion.politeRegion.textContent = "";
                    }
                    if (LiveRegion.assertiveRegion) {
                        LiveRegion.assertiveRegion.textContent = "";
                    }
                }
                /**
                 * Copies lang and dir from the document root to a live region element
                 * so screen readers use the correct language and reading direction.
                 */
                static applyLangDir(element) {
                    const lang = document.documentElement.lang;
                    const dir = document.documentElement.dir;
                    if (lang) {
                        element.setAttribute("lang", lang);
                    }
                    if (dir) {
                        element.setAttribute("dir", dir);
                    }
                }
            }
            Runtime.LiveRegion = LiveRegion;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            class RenderWorker {
                /**
                 * Transfers the canvas to a target worker thread as an OffscreenCanvas.
                 * Called from C# via JSImport on the main browser thread.
                 *
                 * @param canvasId The DOM canvas element ID.
                 * @param targetPthreadId The native pthread ID of the target worker thread.
                 */
                static transferAndSetupGL(canvasId, targetPthreadId) {
                    var _a;
                    const canvas = document.getElementById(canvasId);
                    if (!canvas) {
                        throw new Error(`No <canvas> with id '${canvasId}' was found`);
                    }
                    // Set the canvas drawing buffer size BEFORE transferring.
                    // After transferControlToOffscreen(), the HTMLCanvasElement can no longer be resized.
                    // The OffscreenCanvas inherits these dimensions at transfer time.
                    var scale = window.devicePixelRatio || 1;
                    var rect = document.documentElement.getBoundingClientRect();
                    canvas.width = rect.width * scale;
                    canvas.height = rect.height * scale;
                    const offscreen = canvas.transferControlToOffscreen();
                    const pthreads = (_a = Module.PThread) === null || _a === void 0 ? void 0 : _a.pthreads;
                    const pthreadEntry = pthreads[targetPthreadId];
                    if (!pthreadEntry) {
                        throw new Error(`No pthread found with ID ${targetPthreadId}`);
                    }
                    const worker = pthreadEntry.worker || pthreadEntry;
                    // Transfer the OffscreenCanvas to the target worker
                    worker.postMessage({ type: 'uno-setup-gl', canvas: offscreen }, [offscreen]);
                }
            }
            Runtime.RenderWorker = RenderWorker;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Interop;
        (function (Interop) {
            class Runtime {
                static init() {
                    return "";
                }
                static InvokeJS(command) {
                    // Preseve the original emscripten marshalling semantics
                    // to always return a valid string.
                    return String(eval(command) || "");
                }
            }
            Runtime.engine = Runtime.init();
            Interop.Runtime = Runtime;
        })(Interop = UI.Interop || (UI.Interop = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            /**
             * Factory for creating semantic DOM elements.
             * Each element type has specific event handlers that call back to managed code.
             */
            class SemanticElements {
                /**
                 * Gets the semantics root element.
                 */
                static getSemanticsRoot() {
                    return document.getElementById("uno-semantics-root");
                }
                /**
                 * Gets callbacks from Accessibility class.
                 */
                static getCallbacks() {
                    return Runtime.Accessibility.getCallbacks();
                }
                /**
                 * Sets an ARIA string attribute only when the value has meaningful (non-whitespace)
                 * content; otherwise the attribute is removed/omitted entirely.
                 *
                 * Emitting an empty (or whitespace-only) value such as `aria-label=""` is worse than
                 * omitting it: some screen readers announce "blank", and an empty value explicitly
                 * clears the accessible name rather than letting other name sources apply. A control
                 * with no accessible name must therefore have NO such attribute at all. This mirrors
                 * the omit-when-empty guard used by the generic Accessibility.ts setters.
                 */
                static setAriaStringAttribute(element, name, value) {
                    // Normalize: set the trimmed value (not the raw input). Leading/trailing whitespace
                    // in aria-label causes inconsistent AT announcements (e.g. "  Name  " announces
                    // differently across screen readers) and is never the author's intent.
                    const trimmed = value ? value.trim() : "";
                    if (trimmed.length > 0) {
                        element.setAttribute(name, trimmed);
                    }
                    else {
                        element.removeAttribute(name);
                    }
                }
                /**
                 * Removes any existing DOM element with the given id to prevent duplicates.
                 * Returns the removed element (for potential reuse) or null.
                 */
                static removeExistingById(id) {
                    const existing = document.getElementById(id);
                    if (existing) {
                        existing.remove();
                    }
                    return existing;
                }
                /**
                 * Appends a created semantic element to its proper parent in the tree,
                 * or falls back to the semantics root if the parent is not found.
                 * Automatically removes any pre-existing element with the same id.
                 */
                static appendToParent(element, parentHandle, index) {
                    // Remove any pre-existing element with this id to prevent duplicates
                    SemanticElements.removeExistingById(element.id);
                    let parent = null;
                    if (parentHandle !== 0) {
                        parent = document.getElementById(`uno-semantics-${parentHandle}`);
                    }
                    if (!parent) {
                        Runtime.Accessibility.debugWarn(`[A11y] TS appendToParent: parent NOT FOUND handle=${parentHandle} for element=${element.id} — falling back to semanticsRoot`);
                        parent = SemanticElements.getSemanticsRoot();
                    }
                    if (parent) {
                        if (index != null && index < parent.childElementCount) {
                            parent.insertBefore(element, parent.children[index]);
                        }
                        else {
                            parent.appendChild(element);
                        }
                    }
                }
                /**
                 * Applies common positioning and styling to all semantic elements.
                 */
                static applyCommonStyles(element, x, y, width, height, handle) {
                    element.style.position = 'absolute';
                    element.style.left = `${x}px`;
                    element.style.top = `${y}px`;
                    element.style.width = `${width}px`;
                    element.style.height = `${height}px`;
                    element.id = `uno-semantics-${handle}`;
                    const callbacks = this.getCallbacks();
                    // Common event handlers
                    element.addEventListener('focus', () => {
                        if (callbacks.onFocus) {
                            callbacks.onFocus(handle);
                        }
                    });
                    element.addEventListener('blur', () => {
                        if (callbacks.onBlur) {
                            callbacks.onBlur(handle);
                        }
                    });
                    // Apply debug styling if debug mode is enabled
                    if (Runtime.Accessibility.isDebugModeEnabled()) {
                        element.style.outline = "2px solid rgba(0, 255, 0, 0.7)";
                        element.style.backgroundColor = "rgba(0, 255, 0, 0.1)";
                    }
                }
                /**
                 * Creates a button semantic element and appends it to the semantics root.
                 * Called from C# via JSImport.
                 */
                static createButtonElement(parentHandle, handle, index, x, y, width, height, label, disabled, isFocusable) {
                    const element = document.createElement('button');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    // A disabled control must not be a tab stop (T017), regardless of the peer focusability.
                    Runtime.Accessibility.updateElementFocusability(element, isFocusable && !disabled);
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    if (disabled) {
                        element.disabled = true;
                        element.setAttribute('aria-disabled', 'true');
                    }
                    const callbacks = this.getCallbacks();
                    // Click handler for button activation.
                    // <button> natively fires 'click' on both Enter and Space,
                    // so no separate keydown handler is needed.
                    element.addEventListener('click', (e) => {
                        e.preventDefault();
                        if (callbacks.onInvoke) {
                            callbacks.onInvoke(handle);
                        }
                    });
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a split button: a group of a primary button (or toggle button, when pressed is not null)
                 * and a menu button. Both act on the split button's own peer, through its handle. As in WinUI, the
                 * split button is a single tab stop (the primary button); Alt+Down / F4 opens the menu through the
                 * managed keyboard handling, and assistive technology activates the menu button directly.
                 */
                static createSplitButtonElement(parentHandle, handle, index, x, y, width, height, label, primaryLabel, secondaryLabel, secondaryWidth, expanded, pressed, primaryDisabled, secondaryDisabled, isFocusable) {
                    const group = document.createElement('div');
                    this.applyCommonStyles(group, x, y, width, height, handle);
                    group.setAttribute('role', 'group');
                    group.dataset.unoFocusDelegate = 'true';
                    group.dataset.unoFocusable = String(isFocusable);
                    group.dataset.unoSecondaryWidth = String(secondaryWidth);
                    group.tabIndex = -1;
                    this.setAriaStringAttribute(group, 'aria-label', label);
                    const callbacks = this.getCallbacks();
                    const primary = this.createSplitButtonPart(handle, 'primary', primaryLabel);
                    if (pressed !== null) {
                        primary.setAttribute('aria-pressed', pressed);
                    }
                    primary.addEventListener('click', (e) => {
                        var _a, _b;
                        e.preventDefault();
                        if (primary.hasAttribute('aria-pressed')) {
                            (_a = callbacks.onToggle) === null || _a === void 0 ? void 0 : _a.call(callbacks, handle);
                        }
                        else {
                            (_b = callbacks.onInvoke) === null || _b === void 0 ? void 0 : _b.call(callbacks, handle);
                        }
                    });
                    const secondary = this.createSplitButtonPart(handle, 'secondary', secondaryLabel);
                    secondary.setAttribute('aria-haspopup', 'menu');
                    secondary.setAttribute('aria-expanded', String(expanded));
                    secondary.addEventListener('click', (e) => {
                        var _a;
                        e.preventDefault();
                        (_a = callbacks.onExpandCollapse) === null || _a === void 0 ? void 0 : _a.call(callbacks, handle);
                    });
                    group.appendChild(primary);
                    group.appendChild(secondary);
                    SemanticElements.layoutSplitButtonParts(group);
                    SemanticElements.applySplitButtonState(group, primaryDisabled, secondaryDisabled);
                    this.appendToParent(group, parentHandle, index);
                }
                static createSplitButtonPart(handle, part, label) {
                    const element = document.createElement('button');
                    element.id = `uno-semantics-${handle}-${part}`;
                    element.dataset.unoSplitPart = part;
                    element.style.position = 'absolute';
                    element.style.top = '0px';
                    element.style.bottom = '0px';
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    const handleActivationKey = part === 'primary'
                        // The managed SplitButton handles Enter/Space as a primary click (Click, Command and, for a
                        // ToggleSplitButton, the toggle), so only the duplicate native click is suppressed.
                        ? (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                            }
                        }
                        // The menu part opens the menu through its native click; the managed SplitButton would run the
                        // primary action instead.
                        : (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.stopPropagation();
                            }
                        };
                    element.addEventListener('keydown', handleActivationKey);
                    element.addEventListener('keyup', handleActivationKey);
                    // Focus on either part is focus on the split button.
                    const callbacks = this.getCallbacks();
                    element.addEventListener('focus', () => { var _a; return (_a = callbacks.onFocus) === null || _a === void 0 ? void 0 : _a.call(callbacks, handle); });
                    element.addEventListener('blur', () => { var _a; return (_a = callbacks.onBlur) === null || _a === void 0 ? void 0 : _a.call(callbacks, handle); });
                    return element;
                }
                /**
                 * Lays the parts out against the group's current width and the menu part's measured width
                 * (data-uno-secondary-width), falling back to a default menu width until it is measured.
                 */
                static layoutSplitButtonParts(group) {
                    const primary = SemanticElements.getSplitButtonPart(group, 'primary');
                    const secondary = SemanticElements.getSplitButtonPart(group, 'secondary');
                    if (!primary || !secondary) {
                        return;
                    }
                    const width = parseFloat(group.style.width) || 0;
                    const secondaryWidth = Number(group.dataset.unoSecondaryWidth) || 0;
                    const menuWidth = secondaryWidth > 0 && secondaryWidth < width ? secondaryWidth : Math.min(width / 2, 32);
                    primary.style.left = '0px';
                    primary.style.right = `${menuWidth}px`;
                    secondary.style.right = '0px';
                    secondary.style.width = `${menuWidth}px`;
                }
                /**
                 * Updates the menu part's measured width, unknown when the node was created before layout.
                 */
                static updateSplitButtonGeometry(handle, secondaryWidth) {
                    const group = document.getElementById(`uno-semantics-${handle}`);
                    if (group && group.dataset.unoFocusDelegate === 'true') {
                        group.dataset.unoSecondaryWidth = String(secondaryWidth);
                        SemanticElements.layoutSplitButtonParts(group);
                    }
                }
                /**
                 * Updates the enabled state of each part; the primary part can be disabled alone (CanExecute == false).
                 */
                static updateSplitButtonPartsDisabled(handle, primaryDisabled, secondaryDisabled) {
                    const group = document.getElementById(`uno-semantics-${handle}`);
                    if (group && group.dataset.unoFocusDelegate === 'true') {
                        SemanticElements.applySplitButtonState(group, primaryDisabled, secondaryDisabled);
                    }
                }
                /**
                 * Applies each part's enabled state. The split button is a single tab stop while it is focusable
                 * (kept in data-uno-focusable, also while disabled): the primary part, or the menu part while only the
                 * primary part is disabled.
                 */
                static applySplitButtonState(group, primaryDisabled, secondaryDisabled) {
                    const focusable = group.dataset.unoFocusable === 'true';
                    const tabStop = primaryDisabled ? 'secondary' : 'primary';
                    for (const [part, disabled] of [['primary', primaryDisabled], ['secondary', secondaryDisabled]]) {
                        const button = SemanticElements.getSplitButtonPart(group, part);
                        if (!button) {
                            continue;
                        }
                        button.disabled = disabled;
                        if (disabled) {
                            button.setAttribute('aria-disabled', 'true');
                        }
                        else {
                            button.removeAttribute('aria-disabled');
                        }
                        Runtime.Accessibility.updateElementFocusability(button, part === tabStop && focusable && !disabled);
                    }
                }
                /**
                 * Re-applies the parts' current enabled state, e.g. after the split button's focusability changed.
                 */
                static refreshSplitButtonState(group) {
                    var _a, _b, _c, _d;
                    SemanticElements.applySplitButtonState(group, (_b = (_a = SemanticElements.getSplitButtonPart(group, 'primary')) === null || _a === void 0 ? void 0 : _a.disabled) !== null && _b !== void 0 ? _b : false, (_d = (_c = SemanticElements.getSplitButtonPart(group, 'secondary')) === null || _c === void 0 ? void 0 : _c.disabled) !== null && _d !== void 0 ? _d : false);
                }
                /**
                 * Returns the part that takes focus for a split button node: the primary part, or the menu part while
                 * only the primary part is disabled.
                 */
                static getSplitButtonFocusTarget(group) {
                    const primary = SemanticElements.getSplitButtonPart(group, 'primary');
                    if (primary && !primary.disabled) {
                        return primary;
                    }
                    const secondary = SemanticElements.getSplitButtonPart(group, 'secondary');
                    return secondary && !secondary.disabled ? secondary : primary;
                }
                /**
                 * Updates the names of a split button: the group's explicit name and its two parts.
                 */
                static updateSplitButtonLabels(handle, label, primaryLabel, secondaryLabel) {
                    const group = document.getElementById(`uno-semantics-${handle}`);
                    if (!group) {
                        return;
                    }
                    SemanticElements.setOrRemoveLabel(group, label);
                    const primary = SemanticElements.getSplitButtonPart(group, 'primary');
                    if (primary) {
                        SemanticElements.setOrRemoveLabel(primary, primaryLabel);
                    }
                    const secondary = SemanticElements.getSplitButtonPart(group, 'secondary');
                    if (secondary) {
                        SemanticElements.setOrRemoveLabel(secondary, secondaryLabel);
                    }
                }
                static setOrRemoveLabel(element, label) {
                    if (label) {
                        element.setAttribute('aria-label', label);
                    }
                    else {
                        element.removeAttribute('aria-label');
                    }
                }
                /**
                 * Returns the named part of a split button node ("primary" or "secondary"), or null for other nodes.
                 */
                static getSplitButtonPart(element, part) {
                    return element.dataset.unoFocusDelegate === 'true'
                        ? element.querySelector(`:scope > [data-uno-split-part="${part}"]`)
                        : null;
                }
                /**
                 * Creates a toggle button semantic element (button with aria-pressed).
                 * Used for ToggleButton, AppBarToggleButton, etc.
                 * Called from C# via JSImport.
                 */
                static createToggleButtonElement(parentHandle, handle, index, x, y, width, height, label, pressed, disabled, isFocusable) {
                    const element = document.createElement('button');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    // A disabled control must not be a tab stop (T017).
                    Runtime.Accessibility.updateElementFocusability(element, isFocusable && !disabled);
                    // aria-pressed for toggle button pattern (distinct from aria-checked for checkboxes)
                    element.setAttribute('aria-pressed', pressed);
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    if (disabled) {
                        element.disabled = true;
                        element.setAttribute('aria-disabled', 'true');
                    }
                    const callbacks = this.getCallbacks();
                    // <button> natively fires 'click' on both Enter and Space,
                    // so no separate keydown handler is needed.
                    element.addEventListener('click', (e) => {
                        e.preventDefault();
                        if (callbacks.onToggle) {
                            callbacks.onToggle(handle);
                        }
                    });
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a switch semantic element (role="switch" with aria-checked).
                 * Used for ToggleSwitch which maps to the ARIA switch pattern.
                 * Called from C# via JSImport.
                 */
                static createSwitchElement(parentHandle, handle, index, x, y, width, height, label, isOn, disabled, isFocusable) {
                    const element = document.createElement('button');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    // A disabled control must not be a tab stop (T017).
                    Runtime.Accessibility.updateElementFocusability(element, isFocusable && !disabled);
                    // role="switch" with aria-checked for ToggleSwitch (ARIA switch pattern)
                    element.setAttribute('role', 'switch');
                    element.setAttribute('aria-checked', isOn);
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    if (disabled) {
                        element.disabled = true;
                        element.setAttribute('aria-disabled', 'true');
                    }
                    const callbacks = this.getCallbacks();
                    // <button> natively fires 'click' on both Enter and Space,
                    // so no separate keydown handler is needed.
                    element.addEventListener('click', (e) => {
                        e.preventDefault();
                        if (callbacks.onToggle) {
                            callbacks.onToggle(handle);
                        }
                    });
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a slider (range input) semantic element.
                 * Called from C# via JSImport.
                 */
                static createSliderElement(parentHandle, handle, index, x, y, width, height, value, min, max, step, orientation, valueText, isFocusable) {
                    const element = document.createElement('input');
                    element.type = 'range';
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    Runtime.Accessibility.updateElementFocusability(element, isFocusable);
                    // Set range properties
                    element.min = String(min);
                    element.max = String(max);
                    element.value = String(value);
                    element.step = String(step);
                    // Set ARIA value attributes for screen readers
                    element.setAttribute('aria-valuenow', String(value));
                    element.setAttribute('aria-valuemin', String(min));
                    element.setAttribute('aria-valuemax', String(max));
                    // aria-valuetext: VoiceOver reads this instead of the raw number
                    // when a human-readable value description is available
                    this.setAriaStringAttribute(element, 'aria-valuetext', valueText);
                    // aria-orientation reflects the XAML Slider.Orientation so screen readers
                    // announce the axis. Emitted for both axes (the implicit default is
                    // horizontal, but being explicit is clearer for AT and tests).
                    element.setAttribute('aria-orientation', orientation === 'vertical' ? 'vertical' : 'horizontal');
                    if (orientation === 'vertical') {
                        // CSS still drives the native vertical rendering; this is presentational
                        // only and complements the semantic aria-orientation above.
                        element.style.writingMode = 'bt-lr';
                        element.style.webkitAppearance = 'slider-vertical';
                    }
                    const callbacks = this.getCallbacks();
                    // Input event handler for value changes (T030)
                    element.addEventListener('input', () => {
                        if (callbacks.onRangeValueChange) {
                            callbacks.onRangeValueChange(handle, parseFloat(element.value));
                        }
                    });
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a checkbox semantic element.
                 * Called from C# via JSImport.
                 */
                static createCheckboxElement(parentHandle, handle, index, x, y, width, height, checkedState, label, isFocusable) {
                    const element = document.createElement('input');
                    element.type = 'checkbox';
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    Runtime.Accessibility.updateElementFocusability(element, isFocusable);
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    // Set checked state (WCAG 4.1.2: aria-checked must match visual state)
                    if (checkedState === 'true') {
                        element.checked = true;
                        element.setAttribute('aria-checked', 'true');
                    }
                    else if (checkedState === 'mixed') {
                        element.indeterminate = true;
                        element.setAttribute('aria-checked', 'mixed');
                    }
                    else {
                        element.setAttribute('aria-checked', 'false');
                    }
                    const callbacks = this.getCallbacks();
                    // Change event handler for toggle events (T040)
                    element.addEventListener('change', () => {
                        if (callbacks.onToggle) {
                            callbacks.onToggle(handle);
                        }
                    });
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a radio button semantic element.
                 * Called from C# via JSImport.
                 */
                static createRadioElement(parentHandle, handle, index, x, y, width, height, checked, label, groupName, isFocusable) {
                    const element = document.createElement('input');
                    element.type = 'radio';
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    // Roving tabindex: only the checked radio in a group is a tab stop; others are
                    // reachable via arrow keys. A non-focusable (e.g. disabled) radio is never a
                    // tab stop (T017). When no radio in the group is checked yet, the APG roving
                    // pattern requires exactly one tab stop -- promote this radio if it is the
                    // first focusable one in its name group (checked below, after append).
                    element.tabIndex = (isFocusable && checked) ? 0 : -1;
                    element.style.pointerEvents = 'none';
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    if (groupName) {
                        element.name = groupName;
                    }
                    element.checked = checked;
                    const callbacks = this.getCallbacks();
                    // RadioButton exposes ISelectionItemProvider (not Toggle); route DOM activation to
                    // OnSelection -> Select(). onToggle would be a no-op (the radio peer has no Toggle pattern).
                    element.addEventListener('change', () => {
                        if (callbacks.onSelection) {
                            callbacks.onSelection(handle);
                        }
                    });
                    this.appendToParent(element, parentHandle, index);
                    // APG roving-tabindex fallback: if this focusable, unchecked radio joined a
                    // named group that still has no tab stop, promote it to tabIndex=0 so the
                    // group can be reached via Tab. Without this, a group where nothing is
                    // initially checked would be entirely unreachable from the keyboard.
                    if (isFocusable && !checked && groupName) {
                        const groupRadios = document.querySelectorAll(`input[type="radio"][name="${CSS.escape(groupName)}"]`);
                        let hasTabStop = false;
                        for (let i = 0; i < groupRadios.length; i++) {
                            const r = groupRadios[i];
                            if (r !== element && r.tabIndex === 0) {
                                hasTabStop = true;
                                break;
                            }
                        }
                        if (!hasTabStop) {
                            element.tabIndex = 0;
                        }
                    }
                }
                /**
                 * Creates a heading semantic element (h1-h6).
                 * VoiceOver uses headings for rotor navigation (VO+U → Headings).
                 * Called from C# via JSImport.
                 */
                static createHeadingElement(parentHandle, handle, index, x, y, width, height, level, label, _isFocusable) {
                    // HTML only has <h1>-<h6>, so the tag is clamped to that range, but the TRUE WinUI
                    // level (1-9) is preserved on aria-level so assistive tech sees the real depth (FR-011).
                    const trueLevel = Math.max(1, Math.min(9, level));
                    const tagLevel = Math.min(6, trueLevel);
                    const element = document.createElement(`h${tagLevel}`);
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    // A heading is a structural/rotor landmark, not a tab stop: it gets NO tabindex (T014).
                    // _isFocusable is accepted for interop-signature uniformity but intentionally unused here.
                    element.style.pointerEvents = 'none';
                    // Reset default heading styles so they don't affect layout
                    element.style.margin = '0';
                    element.style.padding = '0';
                    element.style.fontSize = 'inherit';
                    element.style.fontWeight = 'inherit';
                    const trimmedLabel = (label !== null && label !== void 0 ? label : '').trim();
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    if (trimmedLabel.length > 0) {
                        element.textContent = trimmedLabel;
                    }
                    element.setAttribute('aria-level', String(trueLevel));
                    this.appendToParent(element, parentHandle, index);
                }
                static createTextElement(parentHandle, handle, index, x, y, width, height, text, isBlock, _isFocusable) {
                    const element = document.createElement(isBlock ? 'p' : 'span');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    // Standalone body text: non-interactive, not a tab stop. Only textContent is exposed
                    // (no aria-label, no role) so it is read once as plain text. _isFocusable is unused.
                    element.style.pointerEvents = 'none';
                    element.style.margin = '0';
                    element.style.padding = '0';
                    element.style.fontSize = 'inherit';
                    element.style.fontWeight = 'inherit';
                    element.textContent = text;
                    // Lets live name updates target this node's content instead of aria-label.
                    element.dataset.unoStandaloneText = "true";
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a text input semantic element.
                 * Called from C# via JSImport.
                 */
                static createTextBoxElement(parentHandle, handle, index, x, y, width, height, value, multiline, password, isReadOnly, selectionStart, selectionEnd, selectionIsBackward, isSpellCheckEnabled, isFocusable) {
                    let element;
                    if (multiline) {
                        element = document.createElement('textarea');
                    }
                    else {
                        element = document.createElement('input');
                        element.type = password ? 'password' : 'text';
                    }
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    Runtime.Accessibility.updateElementFocusability(element, isFocusable);
                    element.value = value;
                    const maxLen = value.length;
                    const initialSelectionStart = Math.max(0, Math.min(selectionStart, maxLen));
                    const initialSelectionEnd = Math.max(initialSelectionStart, Math.min(selectionEnd, maxLen));
                    try {
                        element.setSelectionRange(initialSelectionStart, initialSelectionEnd, selectionIsBackward ? 'backward' : 'forward');
                    }
                    catch (_a) {
                        // Some browsers/input types may reject selection updates before focus.
                    }
                    const spellcheck = isSpellCheckEnabled && !password;
                    element.spellcheck = spellcheck;
                    element.setAttribute('spellcheck', String(spellcheck));
                    if (isReadOnly) {
                        element.readOnly = true;
                    }
                    const callbacks = this.getCallbacks();
                    // Block native character insertion so the managed TextBox KeyDown path is the single
                    // source of text edits. Without this, the key is inserted both by the browser (into
                    // this <input>) and by managed OnKeyDownSkia, producing duplicated input once a11y
                    // moves focus to the semantic element instead of the invisible TextBox <input>.
                    Runtime.BrowserInvisibleTextBoxViewExtension.attachTextInputKeyHandlers(element, multiline);
                    element.addEventListener('paste', (event) => {
                        var _a, _b;
                        const source = (_b = (_a = event.clipboardData) === null || _a === void 0 ? void 0 : _a.getData('text')) !== null && _b !== void 0 ? _b : '';
                        if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                            Runtime.BrowserInvisibleTextBoxViewExtension.onNativePasteAsync(source);
                        }
                        else {
                            const sourceLimit = Runtime.BrowserInvisibleTextBoxViewExtension.getNativePasteSourceLimit();
                            Runtime.BrowserInvisibleTextBoxViewExtension.onNativePaste(source.length > sourceLimit ? source.substring(0, sourceLimit) : source);
                        }
                        event.preventDefault();
                    });
                    // Input event handler for text changes (T050)
                    element.addEventListener('input', (ev) => {
                        var _a, _b;
                        // Intermediate IME readings are not edits; compositionend reports the committed value once.
                        if (ev.isComposing) {
                            return;
                        }
                        if (callbacks.onTextInput) {
                            callbacks.onTextInput(handle, element.value, (_a = element.selectionStart) !== null && _a !== void 0 ? _a : 0, (_b = element.selectionEnd) !== null && _b !== void 0 ? _b : 0, element.selectionDirection === 'backward');
                        }
                    });
                    element.addEventListener('select', () => {
                        var _a, _b;
                        if (callbacks.onTextSelectionChanged) {
                            callbacks.onTextSelectionChanged(handle, (_a = element.selectionStart) !== null && _a !== void 0 ? _a : 0, (_b = element.selectionEnd) !== null && _b !== void 0 ? _b : 0, element.selectionDirection === 'backward');
                        }
                    });
                    // Handle IME composition events for international text input (T055)
                    element.addEventListener('compositionstart', () => {
                        SemanticElements.composingHandle = handle;
                    });
                    element.addEventListener('blur', () => {
                        if (SemanticElements.composingHandle === handle) {
                            SemanticElements.composingHandle = 0;
                        }
                    });
                    element.addEventListener('compositionend', () => {
                        var _a, _b;
                        // Cleared before the callback: managed code flushes re-adds it deferred while composing.
                        if (SemanticElements.composingHandle === handle) {
                            SemanticElements.composingHandle = 0;
                        }
                        if (callbacks.onTextInput) {
                            callbacks.onTextInput(handle, element.value, (_a = element.selectionStart) !== null && _a !== void 0 ? _a : 0, (_b = element.selectionEnd) !== null && _b !== void 0 ? _b : 0, element.selectionDirection === 'backward');
                        }
                    });
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a combobox semantic element.
                 * Called from C# via JSImport.
                 */
                static createComboBoxElement(parentHandle, handle, index, x, y, width, height, expanded, selectedValue, isFocusable) {
                    const element = document.createElement('div');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    element.setAttribute('role', 'combobox');
                    element.setAttribute('aria-expanded', String(expanded));
                    // aria-haspopup is applied post-create from the C# value (AriaAttributes.HasPopup),
                    // not hardcoded here (FR-028).
                    Runtime.Accessibility.updateElementFocusability(element, isFocusable);
                    SemanticElements.setComboBoxValue(element, selectedValue);
                    const callbacks = this.getCallbacks();
                    // Keys are not handled here: they bubble to the document listener and reach the XAML ComboBox,
                    // which opens, navigates, commits and cancels by itself. A handler here would act on the same
                    // key press a second time.
                    // Click handler for expand/collapse (assistive technology activation)
                    element.addEventListener('click', (e) => {
                        e.preventDefault();
                        if (callbacks.onExpandCollapse) {
                            callbacks.onExpandCollapse(handle);
                        }
                    });
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a listbox semantic element.
                 * Called from C# via JSImport.
                 */
                static createListBoxElement(parentHandle, handle, index, x, y, width, height, multiselect, _isFocusable) {
                    const element = document.createElement('div');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    element.setAttribute('role', 'listbox');
                    // Roving model (T015): the composite container is not itself a tab stop; focus rests on
                    // the active descendant item. _isFocusable is accepted for signature uniformity.
                    element.tabIndex = -1;
                    element.style.pointerEvents = 'none';
                    if (multiselect) {
                        element.setAttribute('aria-multiselectable', 'true');
                    }
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a list item semantic element.
                 * Called from C# via JSImport.
                 */
                static createListItemElement(parentHandle, handle, index, x, y, width, height, selected, positionInSet, sizeOfSet, _isFocusable) {
                    const element = document.createElement('div');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    element.setAttribute('role', 'option');
                    element.setAttribute('aria-selected', String(selected));
                    element.setAttribute('aria-posinset', String(positionInSet));
                    element.setAttribute('aria-setsize', String(sizeOfSet));
                    // Composite item stays at -1 (parent listbox manages focus via roving / activedescendant).
                    // _isFocusable is accepted for signature uniformity.
                    element.tabIndex = -1;
                    element.style.pointerEvents = 'none';
                    const callbacks = this.getCallbacks();
                    // Click handler for selection (T073)
                    element.addEventListener('click', () => {
                        if (callbacks.onSelection) {
                            callbacks.onSelection(handle);
                        }
                    });
                    // Keyboard handler for Enter/Space selection
                    element.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            if (callbacks.onSelection) {
                                callbacks.onSelection(handle);
                            }
                        }
                    });
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Updates the value of a slider element and its ARIA attributes.
                 */
                static updateSliderValue(handle, value, min, max, valueText) {
                    const element = document.getElementById(`uno-semantics-${handle}`);
                    if (element && element.type === 'range') {
                        element.min = String(min);
                        element.max = String(max);
                        element.value = String(value);
                        element.setAttribute('aria-valuenow', String(value));
                        element.setAttribute('aria-valuemin', String(min));
                        element.setAttribute('aria-valuemax', String(max));
                        if (valueText) {
                            element.setAttribute('aria-valuetext', valueText);
                        }
                        else {
                            element.removeAttribute('aria-valuetext');
                        }
                    }
                }
                /**
                 * Updates the value of a text input element.
                 */
                static updateTextBoxValue(handle, value, selectionStart, selectionEnd, selectionIsBackward) {
                    const element = document.getElementById(`uno-semantics-${handle}`);
                    if (element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA')) {
                        // Skip no-op writes to avoid caret and IME churn when the DOM value already matches.
                        if (element.value !== value) {
                            element.value = value;
                            Runtime.BrowserInvisibleTextBoxViewExtension.countFocusedInputWrite(element);
                        }
                        // Negative sentinel from C# means "do not touch selection".
                        // This preserves the browser-managed caret for browser-originated a11y text input.
                        if (selectionStart >= 0 && selectionEnd >= 0) {
                            // Validate selection range to prevent exceptions
                            const maxLen = value.length;
                            const start = Math.max(0, Math.min(selectionStart, maxLen));
                            const end = Math.max(start, Math.min(selectionEnd, maxLen));
                            try {
                                element.setSelectionRange(start, end, selectionIsBackward ? 'backward' : 'forward');
                                Runtime.BrowserInvisibleTextBoxViewExtension.countFocusedInputWrite(element);
                            }
                            catch (_a) {
                                // Some input types (e.g., password in some browsers) don't support setSelectionRange
                            }
                        }
                    }
                }
                /**
                 * Updates browser spell checking for a text input element.
                 */
                static updateTextBoxSpellCheck(handle, isSpellCheckEnabled) {
                    const element = document.getElementById(`uno-semantics-${handle}`);
                    if (element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA')) {
                        const spellcheck = isSpellCheckEnabled && element.getAttribute('type') !== 'password';
                        element.spellcheck = spellcheck;
                        element.setAttribute('spellcheck', String(spellcheck));
                    }
                }
                /**
                 * Updates the read-only state of a text input element.
                 */
                static updateTextBoxReadOnly(handle, isReadOnly) {
                    const element = document.getElementById(`uno-semantics-${handle}`);
                    if (element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA')) {
                        element.readOnly = isReadOnly;
                        if (isReadOnly) {
                            element.setAttribute('aria-readonly', 'true');
                        }
                        else {
                            element.removeAttribute('aria-readonly');
                        }
                    }
                }
                /**
                 * Updates the placeholder text of a text input element.
                 */
                static updateTextBoxPlaceholder(handle, placeholder) {
                    const element = document.getElementById(`uno-semantics-${handle}`);
                    if (element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA')) {
                        element.placeholder = placeholder !== null && placeholder !== void 0 ? placeholder : '';
                    }
                }
                /**
                 * Updates the expanded/collapsed state of a combobox element.
                 */
                static updateExpandCollapseState(handle, expanded) {
                    SemanticElements.applyItemStateWhenCreated(`uno-semantics-${handle}`, 'expanded', element => {
                        var _a;
                        ((_a = SemanticElements.getSplitButtonPart(element, 'secondary')) !== null && _a !== void 0 ? _a : element).setAttribute('aria-expanded', String(expanded));
                        // Clear activedescendant when collapsing
                        if (!expanded) {
                            SemanticElements.setActiveDescendant(element, null);
                        }
                    });
                }
                /**
                 * Updates aria-activedescendant on a combobox/listbox to point to the active option.
                 * Screen readers use this to announce the currently focused option without moving DOM focus.
                 */
                static updateActiveDescendant(containerHandle, activeItemHandle) {
                    const activeId = activeItemHandle !== 0 ? `uno-semantics-${activeItemHandle}` : null;
                    SemanticElements.applyItemStateWhenCreated(`uno-semantics-${containerHandle}`, 'activedescendant', container => {
                        // A reference to a missing option is ignored by the browser and never announced.
                        if (activeId === null) {
                            SemanticElements.setActiveDescendant(container, null);
                        }
                        else if (document.getElementById(activeId) && container.getAttribute('aria-expanded') !== 'false') {
                            SemanticElements.setActiveDescendant(container, activeId);
                        }
                    }, 
                    // The option may be created by a batched mutation; point at it once it exists.
                    activeId === null || document.getElementById(activeId) !== null);
                }
                /**
                 * Updates aria-rowcount/aria-colcount on a grid; a count of 0 (unknown) omits the attribute.
                 */
                static updateGridCounts(handle, rowCount, colCount) {
                    const element = document.getElementById(`uno-semantics-${handle}`);
                    if (element) {
                        SemanticElements.setOrRemoveCount(element, 'aria-rowcount', rowCount);
                        SemanticElements.setOrRemoveCount(element, 'aria-colcount', colCount);
                    }
                }
                static setOrRemoveCount(element, attribute, count) {
                    if (count > 0) {
                        element.setAttribute(attribute, String(count));
                    }
                    else {
                        element.removeAttribute(attribute);
                    }
                }
                /**
                 * Updates aria-sort on a column header; an empty value removes it.
                 */
                static updateAriaSort(handle, sort) {
                    const element = document.getElementById(`uno-semantics-${handle}`);
                    if (element) {
                        if (sort) {
                            element.setAttribute('aria-sort', sort);
                        }
                        else {
                            element.removeAttribute('aria-sort');
                        }
                    }
                }
                /**
                 * Updates the selected state of a list item element.
                 */
                static updateSelectionState(handle, selected) {
                    SemanticElements.applyItemStateWhenCreated(`uno-semantics-${handle}`, 'selected', element => {
                        element.setAttribute('aria-selected', String(selected));
                    });
                }
                static updateVirtualizedAriaLive(handle, ariaLive) {
                    SemanticElements.applyItemStateWhenCreated(`uno-semantics-${handle}`, 'live', () => {
                        Runtime.Accessibility.updateAriaLive(handle, ariaLive);
                    });
                }
                /**
                 * Applies a state to an element now, or after the virtualized mutations already queued: one of them may
                 * create the element, or carry a realization snapshot taken earlier that must not overwrite this state.
                 * Only the latest request per element and state runs, so a deferred one never overwrites a newer one.
                 */
                static applyItemStateWhenCreated(id, state, apply, canApplyNow = true) {
                    const key = `${state}:${id}`;
                    const pending = SemanticElements.pendingItemStates;
                    const element = document.getElementById(id);
                    if (element && canApplyNow && SemanticElements.virtualizedMutationQueue.length === 0) {
                        pending.delete(key);
                        apply(element);
                        return;
                    }
                    pending.set(key, apply);
                    SemanticElements.scheduleVirtualizedMutation(() => {
                        if (pending.get(key) !== apply) {
                            return;
                        }
                        pending.delete(key);
                        const created = document.getElementById(id);
                        if (created) {
                            apply(created);
                        }
                    });
                }
                /**
                 * Updates the value of a combobox element: the text of its selected item.
                 */
                static updateComboBoxValue(handle, value) {
                    const element = document.getElementById(`uno-semantics-${handle}`);
                    if (element) {
                        SemanticElements.setComboBoxValue(element, value);
                    }
                }
                // A role="combobox" that is not an <input> takes its value from its text content. The value
                // is kept in a text node so the element children (e.g. an editable text box) stay untouched.
                static setComboBoxValue(element, value) {
                    let textNode = null;
                    for (let i = 0; i < element.childNodes.length; i++) {
                        const node = element.childNodes[i];
                        if (node.nodeType === Node.TEXT_NODE) {
                            textNode = node;
                            break;
                        }
                    }
                    if (value) {
                        if (textNode) {
                            textNode.data = value;
                        }
                        else {
                            element.insertBefore(document.createTextNode(value), element.firstChild);
                        }
                    }
                    else if (textNode) {
                        textNode.remove();
                    }
                }
                /**
                 * Updates the disabled state of an element.
                 */
                static updateDisabledState(handle, disabled) {
                    const element = document.getElementById(`uno-semantics-${handle}`);
                    if (element && element.dataset.unoFocusDelegate === 'true') {
                        SemanticElements.applySplitButtonState(element, disabled, disabled);
                        return;
                    }
                    if (element) {
                        if ('disabled' in element) {
                            element.disabled = disabled;
                        }
                        element.setAttribute('aria-disabled', String(disabled));
                    }
                }
                /**
                 * Creates a link (anchor) semantic element and appends it to the semantics root.
                 * Called from C# via JSImport.
                 */
                static createLinkElement(parentHandle, handle, index, x, y, width, height, label, isFocusable) {
                    const element = document.createElement('a');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    Runtime.Accessibility.updateElementFocusability(element, isFocusable);
                    // Native <a> has implicit role="link" — no need to set explicitly
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    const callbacks = this.getCallbacks();
                    element.addEventListener('click', (e) => {
                        e.preventDefault();
                        if (callbacks.onInvoke) {
                            callbacks.onInvoke(handle);
                        }
                    });
                    // Enter/Space reach the XAML control through the document key listener, so no separate
                    // keydown handler is needed.
                    this.appendToParent(element, parentHandle, index);
                }
                // ===== Tab/Tree/Grid/Menu Semantic Elements =====
                /**
                 * Creates a tablist container element.
                 */
                static createTabListElement(parentHandle, handle, index, x, y, width, height, label, _isFocusable) {
                    const element = document.createElement('div');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    element.setAttribute('role', 'tablist');
                    // Roving model (T015): the composite container is not itself a tab stop; the active tab is.
                    // _isFocusable is accepted for signature uniformity.
                    element.tabIndex = -1;
                    element.style.pointerEvents = 'none';
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a tab element with selection and keyboard support.
                 */
                static createTabElement(parentHandle, handle, index, x, y, width, height, label, selected, positionInSet, sizeOfSet, isFocusable) {
                    const element = document.createElement('div');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    element.setAttribute('role', 'tab');
                    element.setAttribute('aria-selected', String(selected));
                    // Roving tabindex: only the selected tab is a tab stop; a non-focusable tab is never one.
                    element.tabIndex = (isFocusable && selected) ? 0 : -1;
                    element.style.pointerEvents = 'none';
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    if (positionInSet > 0 && sizeOfSet > 0) {
                        element.setAttribute('aria-posinset', String(positionInSet));
                        element.setAttribute('aria-setsize', String(sizeOfSet));
                    }
                    const callbacks = this.getCallbacks();
                    element.addEventListener('click', () => {
                        if (callbacks.onSelection) {
                            callbacks.onSelection(handle);
                        }
                    });
                    element.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            if (callbacks.onSelection) {
                                callbacks.onSelection(handle);
                            }
                        }
                    });
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a tree container element.
                 */
                static createTreeElement(parentHandle, handle, index, x, y, width, height, label, multiselectable, _isFocusable) {
                    const element = document.createElement('div');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    element.setAttribute('role', 'tree');
                    // Roving model (T015): the composite container is not itself a tab stop; the active treeitem is.
                    // _isFocusable is accepted for signature uniformity.
                    element.tabIndex = -1;
                    element.style.pointerEvents = 'none';
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    if (multiselectable) {
                        element.setAttribute('aria-multiselectable', 'true');
                    }
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a treeitem element with level, expanded state, and selection.
                 */
                static createTreeItemElement(parentHandle, handle, index, x, y, width, height, label, level, expanded, selected, positionInSet, sizeOfSet, _isFocusable) {
                    const element = document.createElement('div');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    element.setAttribute('role', 'treeitem');
                    // Composite item stays at -1 (parent tree manages focus via roving / activedescendant).
                    // _isFocusable is accepted for signature uniformity.
                    element.tabIndex = -1;
                    element.style.pointerEvents = 'none';
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    if (level > 0) {
                        element.setAttribute('aria-level', String(level));
                    }
                    // expanded: "true", "false", or "none" (leaf node)
                    if (expanded !== 'none') {
                        element.setAttribute('aria-expanded', expanded);
                    }
                    element.setAttribute('aria-selected', String(selected));
                    if (positionInSet > 0 && sizeOfSet > 0) {
                        element.setAttribute('aria-posinset', String(positionInSet));
                        element.setAttribute('aria-setsize', String(sizeOfSet));
                    }
                    const callbacks = this.getCallbacks();
                    element.addEventListener('click', () => {
                        if (callbacks.onSelection) {
                            callbacks.onSelection(handle);
                        }
                    });
                    // WAI-ARIA tree item keyboard pattern
                    element.addEventListener('keydown', (e) => {
                        var _a, _b, _c, _d, _e, _f, _g;
                        const currentExpanded = element.getAttribute('aria-expanded');
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            if (callbacks.onSelection) {
                                callbacks.onSelection(handle);
                            }
                        }
                        else if (e.key === 'ArrowRight') {
                            if (currentExpanded === 'false') {
                                // Expand collapsed node
                                e.preventDefault();
                                if (callbacks.onExpandCollapse) {
                                    callbacks.onExpandCollapse(handle);
                                }
                            }
                            else if (currentExpanded === 'true') {
                                // Move to first child
                                e.preventDefault();
                                const firstChild = element.querySelector('[role="treeitem"]');
                                if (firstChild) {
                                    firstChild.focus();
                                }
                            }
                        }
                        else if (e.key === 'ArrowLeft') {
                            if (currentExpanded === 'true') {
                                // Collapse expanded node
                                e.preventDefault();
                                if (callbacks.onExpandCollapse) {
                                    callbacks.onExpandCollapse(handle);
                                }
                            }
                            else {
                                // Move to parent tree item
                                e.preventDefault();
                                const parentItem = (_a = element.parentElement) === null || _a === void 0 ? void 0 : _a.closest('[role="treeitem"]');
                                if (parentItem) {
                                    parentItem.focus();
                                }
                            }
                        }
                        else if (e.key === 'ArrowDown') {
                            // Move to next visible tree item
                            e.preventDefault();
                            const allItems = Array.from((_c = (_b = element.closest('[role="tree"]')) === null || _b === void 0 ? void 0 : _b.querySelectorAll('[role="treeitem"]')) !== null && _c !== void 0 ? _c : []);
                            const currentIndex = allItems.indexOf(element);
                            if (currentIndex >= 0 && currentIndex < allItems.length - 1) {
                                allItems[currentIndex + 1].focus();
                            }
                        }
                        else if (e.key === 'ArrowUp') {
                            // Move to previous visible tree item
                            e.preventDefault();
                            const allItems = Array.from((_e = (_d = element.closest('[role="tree"]')) === null || _d === void 0 ? void 0 : _d.querySelectorAll('[role="treeitem"]')) !== null && _e !== void 0 ? _e : []);
                            const currentIndex = allItems.indexOf(element);
                            if (currentIndex > 0) {
                                allItems[currentIndex - 1].focus();
                            }
                        }
                        else if (e.key === 'Home') {
                            // Move to first tree item
                            e.preventDefault();
                            const firstItem = (_f = element.closest('[role="tree"]')) === null || _f === void 0 ? void 0 : _f.querySelector('[role="treeitem"]');
                            if (firstItem) {
                                firstItem.focus();
                            }
                        }
                        else if (e.key === 'End') {
                            // Move to last tree item
                            e.preventDefault();
                            const allItems = (_g = element.closest('[role="tree"]')) === null || _g === void 0 ? void 0 : _g.querySelectorAll('[role="treeitem"]');
                            if (allItems && allItems.length > 0) {
                                allItems[allItems.length - 1].focus();
                            }
                        }
                    });
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a grid/table container element with row/column count.
                 */
                static createGridElement(parentHandle, handle, index, x, y, width, height, label, rowCount, colCount, multiSelectable, _isFocusable) {
                    const element = document.createElement('table');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    element.setAttribute('role', 'grid');
                    // Roving model (T015): the composite container is not itself a tab stop; the active cell is.
                    // _isFocusable is accepted for signature uniformity.
                    element.tabIndex = -1;
                    element.style.pointerEvents = 'none';
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    if (rowCount > 0) {
                        element.setAttribute('aria-rowcount', String(rowCount));
                    }
                    if (colCount > 0) {
                        element.setAttribute('aria-colcount', String(colCount));
                    }
                    if (multiSelectable) {
                        element.setAttribute('aria-multiselectable', 'true');
                    }
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a grid row element.
                 */
                static createGridRowElement(parentHandle, handle, index, x, y, width, height, rowIndex, selectable, selected, _isFocusable) {
                    const element = document.createElement('div');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    element.setAttribute('role', 'row');
                    element.style.pointerEvents = 'none';
                    // A row is a structural grouping, not a tab stop: it gets no tabindex.
                    // _isFocusable is accepted for signature uniformity.
                    if (rowIndex > 0) {
                        element.setAttribute('aria-rowindex', String(rowIndex));
                    }
                    if (selectable) {
                        element.setAttribute('aria-selected', String(selected));
                    }
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a grid cell element.
                 */
                static createGridCellElement(parentHandle, handle, index, x, y, width, height, label, rowIndex, colIndex, selectable, selected, _isFocusable) {
                    const element = document.createElement('div');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    element.setAttribute('role', 'gridcell');
                    // Composite item stays at -1 (parent grid manages focus via roving / activedescendant).
                    // _isFocusable is accepted for signature uniformity.
                    element.tabIndex = -1;
                    element.style.pointerEvents = 'none';
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    if (rowIndex > 0) {
                        element.setAttribute('aria-rowindex', String(rowIndex));
                    }
                    if (colIndex > 0) {
                        element.setAttribute('aria-colindex', String(colIndex));
                    }
                    if (selectable) {
                        element.setAttribute('aria-selected', String(selected));
                    }
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a column header element.
                 */
                static createColumnHeaderElement(parentHandle, handle, index, x, y, width, height, label, colIndex, sort, _isFocusable) {
                    const element = document.createElement('div');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    element.setAttribute('role', 'columnheader');
                    // Composite item stays at -1 (parent grid manages focus via roving / activedescendant).
                    // _isFocusable is accepted for signature uniformity.
                    element.tabIndex = -1;
                    element.style.pointerEvents = 'none';
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    if (colIndex > 0) {
                        element.setAttribute('aria-colindex', String(colIndex));
                    }
                    if (sort) {
                        element.setAttribute('aria-sort', sort);
                    }
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a menu container element.
                 */
                static createMenuElement(parentHandle, handle, index, x, y, width, height, label, _isFocusable) {
                    const element = document.createElement('div');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    element.setAttribute('role', 'menu');
                    // Roving model (T015): the composite container is not itself a tab stop; the active menuitem is.
                    // _isFocusable is accepted for signature uniformity.
                    element.tabIndex = -1;
                    element.style.pointerEvents = 'none';
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Creates a menuitem element.
                 */
                static createMenuItemElement(parentHandle, handle, index, x, y, width, height, label, disabled, hasSubmenu, _isFocusable) {
                    const element = document.createElement('div');
                    this.applyCommonStyles(element, x, y, width, height, handle);
                    element.setAttribute('role', 'menuitem');
                    // Composite item stays at -1 (parent menu manages focus via roving). A disabled menuitem
                    // is likewise not a tab stop (T017). _isFocusable is accepted for signature uniformity.
                    element.tabIndex = -1;
                    element.style.pointerEvents = 'none';
                    this.setAriaStringAttribute(element, 'aria-label', label);
                    if (disabled) {
                        element.setAttribute('aria-disabled', 'true');
                    }
                    if (hasSubmenu) {
                        element.setAttribute('aria-haspopup', 'menu');
                    }
                    const callbacks = this.getCallbacks();
                    element.addEventListener('click', () => {
                        if (callbacks.onInvoke) {
                            callbacks.onInvoke(handle);
                        }
                    });
                    // WAI-ARIA menu item keyboard pattern
                    element.addEventListener('keydown', (e) => {
                        var _a, _b, _c, _d;
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            if (callbacks.onInvoke) {
                                callbacks.onInvoke(handle);
                            }
                        }
                        else if (e.key === 'ArrowDown') {
                            // Move to next menu item
                            e.preventDefault();
                            const allItems = Array.from((_b = (_a = element.parentElement) === null || _a === void 0 ? void 0 : _a.querySelectorAll('[role="menuitem"]')) !== null && _b !== void 0 ? _b : []);
                            const currentIndex = allItems.indexOf(element);
                            if (currentIndex >= 0 && currentIndex < allItems.length - 1) {
                                allItems[currentIndex + 1].focus();
                            }
                        }
                        else if (e.key === 'ArrowUp') {
                            // Move to previous menu item
                            e.preventDefault();
                            const allItems = Array.from((_d = (_c = element.parentElement) === null || _c === void 0 ? void 0 : _c.querySelectorAll('[role="menuitem"]')) !== null && _d !== void 0 ? _d : []);
                            const currentIndex = allItems.indexOf(element);
                            if (currentIndex > 0) {
                                allItems[currentIndex - 1].focus();
                            }
                        }
                        else if (e.key === 'ArrowRight' && hasSubmenu) {
                            // Open submenu
                            e.preventDefault();
                            if (callbacks.onExpandCollapse) {
                                callbacks.onExpandCollapse(handle);
                            }
                        }
                        else if (e.key === 'Escape') {
                            // Close menu (move focus to parent)
                            e.preventDefault();
                            const parentMenu = element.parentElement;
                            if (parentMenu) {
                                parentMenu.focus();
                            }
                        }
                    });
                    this.appendToParent(element, parentHandle, index);
                }
                /**
                 * Schedules a virtualized mutation to be flushed in the next animation frame.
                 */
                static scheduleVirtualizedMutation(mutation) {
                    SemanticElements.virtualizedMutationQueue.push(mutation);
                    if (SemanticElements.virtualizedRafId === 0) {
                        SemanticElements.virtualizedRafId = requestAnimationFrame(() => {
                            SemanticElements.flushVirtualizedMutations();
                        });
                    }
                }
                /**
                 * Drops queued virtualized mutations; used when the semantic DOM is torn down.
                 */
                static resetVirtualizedMutations() {
                    if (SemanticElements.virtualizedRafId !== 0) {
                        cancelAnimationFrame(SemanticElements.virtualizedRafId);
                        SemanticElements.virtualizedRafId = 0;
                    }
                    SemanticElements.virtualizedMutationQueue = [];
                    SemanticElements.pendingItemStates.clear();
                    // The whole semantic DOM goes with it, without a per-item removal to unindex its owners.
                    SemanticElements.activeDescendantOwners.clear();
                }
                /**
                 * Flushes all queued virtualized mutations.
                 */
                static flushVirtualizedMutations() {
                    const queue = SemanticElements.virtualizedMutationQueue;
                    SemanticElements.virtualizedMutationQueue = [];
                    SemanticElements.virtualizedRafId = 0;
                    for (const mutation of queue) {
                        mutation();
                    }
                }
                /**
                 * Registers a virtualized container (creates listbox/grid element).
                 */
                static registerVirtualizedContainer(containerHandle, role, label, multiselectable) {
                    // If an element for this container already exists (created by CreateListBoxElement),
                    // just update its attributes instead of creating a duplicate.
                    const existing = document.getElementById(`uno-semantics-${containerHandle}`);
                    if (existing) {
                        if (label) {
                            existing.setAttribute('aria-label', label);
                        }
                        if (multiselectable) {
                            existing.setAttribute('aria-multiselectable', 'true');
                        }
                        return;
                    }
                    const root = SemanticElements.getSemanticsRoot();
                    if (!root) {
                        return;
                    }
                    const element = document.createElement('div');
                    element.id = `uno-semantics-${containerHandle}`;
                    element.setAttribute('role', role);
                    element.style.position = 'absolute';
                    // Roving model (T015): the virtualized composite container is not itself a tab stop;
                    // focus rests on the active descendant item, consistent with createListBoxElement.
                    element.tabIndex = -1;
                    if (label) {
                        element.setAttribute('aria-label', label);
                    }
                    if (multiselectable) {
                        element.setAttribute('aria-multiselectable', 'true');
                    }
                    root.appendChild(element);
                }
                /**
                 * Adds a semantic element for a realized virtualized item.
                 * Batched via requestAnimationFrame.
                 */
                static addVirtualizedItem(containerHandle, itemHandle, index, totalCount, x, y, width, height, role, label, ownsSelection, selectable, selected, active) {
                    SemanticElements.scheduleVirtualizedMutation(() => {
                        const container = document.getElementById(`uno-semantics-${containerHandle}`);
                        if (!container) {
                            return;
                        }
                        // If an element for this item already exists (created by OnChildAdded→CreateListItemElement),
                        // just update it instead of creating a duplicate.
                        const existingItem = document.getElementById(`uno-semantics-${itemHandle}`);
                        if (existingItem) {
                            existingItem.setAttribute('aria-posinset', String(index + 1));
                            existingItem.setAttribute('aria-setsize', String(totalCount));
                            if (label) {
                                existingItem.setAttribute('aria-label', label);
                            }
                            // Ensure item is inside the correct container
                            if (existingItem.parentElement !== container) {
                                container.appendChild(existingItem);
                            }
                            // Without a selection model (an ItemsRepeater) the node's own peer already set its state.
                            if (ownsSelection) {
                                SemanticElements.applyVirtualizedSelection(container, existingItem, selectable, selected, active);
                            }
                            return;
                        }
                        const element = document.createElement('div');
                        SemanticElements.applyCommonStyles(element, x, y, width, height, itemHandle);
                        element.setAttribute('role', role);
                        // aria-posinset is 1-based, index is 0-based
                        element.setAttribute('aria-posinset', String(index + 1));
                        element.setAttribute('aria-setsize', String(totalCount));
                        element.tabIndex = -1;
                        element.style.pointerEvents = 'none';
                        if (label) {
                            element.setAttribute('aria-label', label);
                        }
                        const callbacks = SemanticElements.getCallbacks();
                        element.addEventListener('click', (e) => {
                            e.preventDefault();
                            if (callbacks.onSelection) {
                                callbacks.onSelection(itemHandle);
                            }
                        });
                        container.appendChild(element);
                        if (ownsSelection) {
                            SemanticElements.applyVirtualizedSelection(container, element, selectable, selected, active);
                        }
                        else if (selectable) {
                            element.setAttribute('aria-selected', String(selected));
                        }
                    });
                }
                /**
                 * Applies a realized item's selection. The container's aria-activedescendant follows its active
                 * item and is dropped when a recycled node now shows a different, inactive item.
                 */
                static applyVirtualizedSelection(container, item, selectable, selected, active) {
                    if (selectable) {
                        item.setAttribute('aria-selected', String(selected));
                    }
                    else {
                        item.removeAttribute('aria-selected');
                    }
                    if (active) {
                        SemanticElements.setActiveDescendant(container, item.id);
                    }
                    else if (container.getAttribute('aria-activedescendant') === item.id) {
                        SemanticElements.setActiveDescendant(container, null);
                    }
                }
                /**
                 * Sets or clears an owner's aria-activedescendant. Every write goes through here to keep the
                 * owner index in sync.
                 */
                static setActiveDescendant(owner, itemId) {
                    const previous = owner.getAttribute('aria-activedescendant');
                    if (previous === itemId) {
                        return;
                    }
                    if (previous) {
                        const owners = SemanticElements.activeDescendantOwners.get(previous);
                        if (owners) {
                            owners.delete(owner);
                            if (owners.size === 0) {
                                SemanticElements.activeDescendantOwners.delete(previous);
                            }
                        }
                    }
                    if (itemId) {
                        owner.setAttribute('aria-activedescendant', itemId);
                        let owners = SemanticElements.activeDescendantOwners.get(itemId);
                        if (!owners) {
                            owners = new Set();
                            SemanticElements.activeDescendantOwners.set(itemId, owners);
                        }
                        owners.add(owner);
                    }
                    else {
                        owner.removeAttribute('aria-activedescendant');
                    }
                }
                /**
                 * Removes every aria-activedescendant that references a node being removed: its container's, or for a
                 * ComboBox option, the head's (outside the listbox subtree).
                 */
                static clearActiveDescendantTo(element) {
                    const owners = element.id ? SemanticElements.activeDescendantOwners.get(element.id) : undefined;
                    if (!owners) {
                        return;
                    }
                    SemanticElements.activeDescendantOwners.delete(element.id);
                    for (const owner of owners) {
                        if (owner.getAttribute('aria-activedescendant') === element.id) {
                            owner.removeAttribute('aria-activedescendant');
                        }
                    }
                }
                /**
                 * Drops index entries for owners removed with a whole subtree (no per-item removal ran for them).
                 * Coalesced to one pass per synchronous batch, so a bulk teardown costs O(owners) once, not per node.
                 */
                static schedulePruneDetachedActiveDescendantOwners() {
                    if (SemanticElements.ownerPruneScheduled || SemanticElements.activeDescendantOwners.size === 0) {
                        return;
                    }
                    SemanticElements.ownerPruneScheduled = true;
                    queueMicrotask(() => {
                        SemanticElements.ownerPruneScheduled = false;
                        SemanticElements.pruneDetachedActiveDescendantOwners();
                    });
                }
                static pruneDetachedActiveDescendantOwners() {
                    for (const [itemId, owners] of SemanticElements.activeDescendantOwners) {
                        for (const owner of owners) {
                            if (!owner.isConnected) {
                                owners.delete(owner);
                            }
                        }
                        if (owners.size === 0) {
                            SemanticElements.activeDescendantOwners.delete(itemId);
                        }
                    }
                }
                /**
                 * Removes a semantic element for an unrealized virtualized item.
                 * Batched via requestAnimationFrame.
                 */
                static removeVirtualizedItem(itemHandle) {
                    SemanticElements.scheduleVirtualizedMutation(() => {
                        const element = document.getElementById(`uno-semantics-${itemHandle}`);
                        if (element && element.parentElement) {
                            SemanticElements.clearActiveDescendantTo(element);
                            element.parentElement.removeChild(element);
                        }
                    });
                }
                /**
                 * Updates the total item count on all realized items in a container.
                 */
                static updateVirtualizedItemCount(containerHandle, totalCount) {
                    const container = document.getElementById(`uno-semantics-${containerHandle}`);
                    if (!container) {
                        return;
                    }
                    const items = container.querySelectorAll('[aria-posinset]');
                    items.forEach((el) => {
                        el.setAttribute('aria-setsize', String(totalCount));
                    });
                }
                /**
                 * Unregisters a virtualized container and removes all its semantic elements.
                 */
                static unregisterVirtualizedContainer(containerHandle) {
                    const element = document.getElementById(`uno-semantics-${containerHandle}`);
                    if (element && element.parentElement) {
                        element.parentElement.removeChild(element);
                        SemanticElements.schedulePruneDetachedActiveDescendantOwners();
                    }
                }
            }
            // ===== Virtualized Container Functions =====
            /**
             * Queue for batching virtualized item DOM mutations via requestAnimationFrame.
             */
            SemanticElements.virtualizedMutationQueue = [];
            SemanticElements.virtualizedRafId = 0;
            /** Handle of the text input with an IME composition in progress, or 0. */
            SemanticElements.composingHandle = 0;
            /**
             * Latest item state still waiting for its element, keyed by state and element id.
             */
            SemanticElements.pendingItemStates = new Map();
            /**
             * Owners of aria-activedescendant keyed by the referenced item id, so removing an item doesn't need a
             * document-wide scan. An item can have two owners: its listbox and, for a ComboBox option, the head.
             */
            SemanticElements.activeDescendantOwners = new Map();
            SemanticElements.ownerPruneScheduled = false;
            Runtime.SemanticElements = SemanticElements;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            class SoftwareBrowserRenderer {
                constructor(canvas) {
                    this.pixelBuffer = -1;
                    this.canvas = canvas;
                    this.ctx2D = this.canvas.getContext("2d");
                    if (!this.ctx2D) {
                        throw 'Unable to acquire 2D rendering context for the provided <canvas> element';
                    }
                }
                static tryCreateInstance(canvasId) {
                    try {
                        if (!canvasId)
                            throw 'No <canvas> element or ID was provided';
                        const canvas = document.getElementById(canvasId);
                        if (!canvas)
                            throw `No <canvas> with id ${canvasId} was found`;
                        const instance = new SoftwareBrowserRenderer(canvas);
                        return {
                            success: true,
                            instance: instance,
                        };
                    }
                    catch (e) {
                        return {
                            success: false,
                            error: e.toString()
                        };
                    }
                }
                static resizePixelBuffer(instance, width, height) {
                    if (instance.pixelBuffer !== -1) {
                        Module._free(instance.pixelBuffer);
                    }
                    instance.pixelBuffer = Module._malloc(width * height * 4);
                    instance.clampedArray = new Uint8ClampedArray(Module.HEAPU8.buffer, instance.pixelBuffer, width * height * 4);
                    return instance.pixelBuffer;
                }
                static isPixelBufferValid(instance) {
                    var _a;
                    // The clampedArray might suddenly becomes zero-length because the runtime
                    // decided to resize the heap.
                    return ((_a = instance.clampedArray) === null || _a === void 0 ? void 0 : _a.length) > 0;
                }
                static blitSoftware(instance, width, height) {
                    const imageData = new ImageData(instance.clampedArray, width, height);
                    instance.ctx2D.putImageData(imageData, 0, 0);
                }
            }
            Runtime.SoftwareBrowserRenderer = SoftwareBrowserRenderer;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            // Single source of truth for the well-known DOM element ids of the browser head.
            // Multiple modules (window wrapper, text-box view) key behaviour off these ids, so a
            // rename must happen in exactly one place.
            class UnoDomIds {
            }
            UnoDomIds.canvas = "uno-canvas";
            UnoDomIds.input = "uno-input";
            Runtime.UnoDomIds = UnoDomIds;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
// JS WebGL2 shim called from C# WasmGLFunctions.cs via [JSImport].
// Pointer args are byte offsets into Module.HEAP*; we decode them here.
// Object handles (programs/shaders/buffers/...) follow emscripten's library_webgl.js
// conventions so they coexist with anything window.GL has already touched.
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            function gl() {
                const ctx = window.GL.currentContext;
                if (!ctx || !ctx.GLctx) {
                    throw "WasmGLFunctions: no current WebGL context. Did MakeCurrent run?";
                }
                return ctx.GLctx;
            }
            function tables() {
                const G = window.GL;
                // Lazily ensure each handle table exists. Emscripten's library_webgl.js creates the
                // common tables (buffers, programs, ...) at startup, but the WebGL2-era ones (syncs,
                // transformFeedbacks, ...) vary by emscripten version and link configuration.
                G.buffers || (G.buffers = [null]);
                G.programs || (G.programs = [null]);
                G.shaders || (G.shaders = [null]);
                G.textures || (G.textures = [null]);
                G.vaos || (G.vaos = [null]);
                G.framebuffers || (G.framebuffers = [null]);
                G.renderbuffers || (G.renderbuffers = [null]);
                G.uniforms || (G.uniforms = [null]);
                G.samplers || (G.samplers = [null]);
                G.queries || (G.queries = [null]);
                G.syncs || (G.syncs = [null]);
                G.transformFeedbacks || (G.transformFeedbacks = [null]);
                return G;
            }
            function getNewId(table) {
                const G = window.GL;
                if (typeof G.getNewId === "function") {
                    return G.getNewId(table);
                }
                // Fallback: linear scan.
                for (let i = 1; i < table.length; i++) {
                    if (!table[i])
                        return i;
                }
                return table.length;
            }
            function readUInt32Array(ptr, count) {
                // Copy out so we don't depend on heap stability across re-grow.
                return new Uint32Array(window.Module.HEAPU32.buffer, ptr, count).slice();
            }
            function writeUInt32(ptr, value) {
                window.Module.HEAPU32[ptr >> 2] = value;
            }
            function writeInt32(ptr, value) {
                window.Module.HEAP32[ptr >> 2] = value;
            }
            function readCString(ptr, maxLen = -1) {
                const HEAPU8 = window.Module.HEAPU8;
                let end = ptr;
                if (maxLen < 0) {
                    while (HEAPU8[end] !== 0)
                        end++;
                }
                else {
                    end = ptr + maxLen;
                }
                const bytes = HEAPU8.subarray(ptr, end);
                return new TextDecoder("utf-8").decode(bytes);
            }
            function writeCString(ptr, bufSize, str, lengthOutPtr) {
                if (bufSize <= 0) {
                    if (lengthOutPtr !== 0)
                        writeInt32(lengthOutPtr, 0);
                    return;
                }
                const HEAPU8 = window.Module.HEAPU8;
                const bytes = new TextEncoder().encode(str);
                const writable = Math.min(bytes.length, bufSize - 1);
                HEAPU8.set(bytes.subarray(0, writable), ptr);
                HEAPU8[ptr + writable] = 0;
                if (lengthOutPtr !== 0)
                    writeInt32(lengthOutPtr, writable);
            }
            // One-shot portability warnings: emitted the first time a WebGL2-incompatible state
            // combination is detected, so users get an explanation instead of only the per-draw
            // INVALID_OPERATION spam the browser produces.
            const warnedOnce = new Set();
            function warnOnce(key, message) {
                if (!warnedOnce.has(key)) {
                    warnedOnce.add(key);
                    console.warn(message);
                }
            }
            // With a pixel buffer object bound, the pixels/data argument of the TexImage*/TexSubImage*/
            // ReadPixels family is a byte offset into the bound buffer rather than a client-memory
            // pointer, and WebGL2 has dedicated GLintptr overloads for that case.
            function unpackPboBound(ctx) {
                return !!ctx.getParameter(ctx.PIXEL_UNPACK_BUFFER_BINDING);
            }
            function packPboBound(ctx) {
                return !!ctx.getParameter(ctx.PIXEL_PACK_BUFFER_BINDING);
            }
            // WebGL2 (unlike desktop GL) fails every draw with INVALID_OPERATION while the front and
            // back stencil reference/value-mask/write-mask differ; only the funcs/ops may vary per face.
            // The mismatch is recorded when stencil state is set (transient divergence between two
            // consecutive Separate calls is legitimate) and only reported at draw time while the
            // stencil test is enabled.
            function recordStencilMismatch(ctx) {
                ctx.__unoStencilMismatch =
                    ctx.getParameter(ctx.STENCIL_REF) !== ctx.getParameter(ctx.STENCIL_BACK_REF)
                        || ctx.getParameter(ctx.STENCIL_VALUE_MASK) !== ctx.getParameter(ctx.STENCIL_BACK_VALUE_MASK)
                        || ctx.getParameter(ctx.STENCIL_WRITEMASK) !== ctx.getParameter(ctx.STENCIL_BACK_WRITEMASK);
            }
            function warnIfStencilMismatch(ctx) {
                if (ctx.__unoStencilMismatch && ctx.isEnabled(ctx.STENCIL_TEST)) {
                    warnOnce("stencilMismatch", "Draw call with diverging front/back stencil reference, value mask, or write mask. " +
                        "WebGL2 requires them to be identical (only the stencil funcs/ops may differ per face); " +
                        "draws fail with INVALID_OPERATION until they match again.");
                }
            }
            // Static C-string cache for glGetString. Each unique pname value gets a single allocation
            // in wasm memory that we never free, matching glGetString's "pointer remains valid" contract.
            const stringCache = {};
            function allocCString(s) {
                const bytes = new TextEncoder().encode(s);
                const ptr = window.Module._malloc(bytes.length + 1);
                const HEAPU8 = window.Module.HEAPU8;
                HEAPU8.set(bytes, ptr);
                HEAPU8[ptr + bytes.length] = 0;
                return ptr;
            }
            class WasmGLFunctions {
                // ------------------------------------------------------------------------------------
                // State / queries
                // ------------------------------------------------------------------------------------
                static glGetString(name) {
                    var _a;
                    const cached = stringCache[name];
                    if (cached)
                        return cached;
                    const ctx = gl();
                    let value;
                    if (name === 0x1F03 /* GL_EXTENSIONS */) {
                        // ES3 keeps the legacy combined extension string; WebGL2's getParameter does not.
                        value = ((_a = ctx.getSupportedExtensions()) !== null && _a !== void 0 ? _a : []).join(" ");
                    }
                    else {
                        try {
                            value = ctx.getParameter(name);
                            if (value == null)
                                value = "";
                        }
                        catch (_b) {
                            value = "";
                        }
                    }
                    const ptr = allocCString(value);
                    stringCache[name] = ptr;
                    return ptr;
                }
                static glGetIntegerv(pname, dataPtr) {
                    var _a;
                    // GL_MAJOR_VERSION (0x821B) and GL_MINOR_VERSION (0x821C) aren't queryable through
                    // WebGL2's getParameter (they were added to desktop GL/GLES core but never reflected
                    // into WebGL). Parse them out of the VERSION string instead. WebGL 2.0 corresponds to
                    // GLES 3.0 by spec; WebGL 1.0 corresponds to GLES 2.0.
                    if (pname === 0x821B || pname === 0x821C) {
                        const ctx = gl();
                        const versionStr = ctx.getParameter(ctx.VERSION) || "";
                        let major = 0;
                        let minor = 0;
                        const esMatch = versionStr.match(/OpenGL ES (\d+)\.(\d+)/);
                        if (esMatch) {
                            major = parseInt(esMatch[1], 10);
                            minor = parseInt(esMatch[2], 10);
                        }
                        else {
                            const webglMatch = versionStr.match(/WebGL (\d+)\.(\d+)/);
                            if (webglMatch) {
                                const wgMajor = parseInt(webglMatch[1], 10);
                                if (wgMajor >= 2) {
                                    major = 3;
                                    minor = 0;
                                }
                                else {
                                    major = 2;
                                    minor = 0;
                                }
                            }
                        }
                        writeInt32(dataPtr, pname === 0x821B ? major : minor);
                        return;
                    }
                    // GL_NUM_EXTENSIONS is likewise desktop/ES-core only; WebGL2's getParameter rejects it.
                    // Report the count behind getSupportedExtensions so the standard desktop enumeration
                    // idiom (GetIntegerv(NUM_EXTENSIONS) + GetStringi(EXTENSIONS, i)) works.
                    if (pname === 0x821D /* NUM_EXTENSIONS */) {
                        writeInt32(dataPtr, ((_a = gl().getSupportedExtensions()) !== null && _a !== void 0 ? _a : []).length);
                        return;
                    }
                    // More ES3-core scalar pnames WebGL2's getParameter rejects.
                    if (pname === 0x86A2 /* NUM_COMPRESSED_TEXTURE_FORMATS */) {
                        const ctx = gl();
                        const formats = ctx.getParameter(ctx.COMPRESSED_TEXTURE_FORMATS);
                        writeInt32(dataPtr, formats ? formats.length : 0);
                        return;
                    }
                    if (pname === 0x8DFA /* SHADER_COMPILER */) {
                        writeInt32(dataPtr, 1); // WebGL2 always compiles from source
                        return;
                    }
                    if (pname === 0x8DF9 /* NUM_SHADER_BINARY_FORMATS */ || pname === 0x87FE /* NUM_PROGRAM_BINARY_FORMATS */
                        || pname === 0x821E /* CONTEXT_FLAGS */) {
                        writeInt32(dataPtr, 0); // no binary shader/program formats, no context flags
                        return;
                    }
                    if (pname === 0x8DF8 /* SHADER_BINARY_FORMATS */ || pname === 0x87FF /* PROGRAM_BINARY_FORMATS */) {
                        return; // their counts are 0, so there is nothing to write
                    }
                    // Object-binding queries (FRAMEBUFFER_BINDING, RENDERBUFFER_BINDING, BUFFER_*_BINDING,
                    // TEXTURE_BINDING_*, VERTEX_ARRAY_BINDING, CURRENT_PROGRAM) return the bound WebGL*
                    // object - or null when nothing's bound. Reverse-map to the integer id we stamped onto
                    // them in glGen*. Look the object up in the table as a fallback in case .name wasn't
                    // set (e.g. objects auto-created on first bind by external code).
                    if (pname === 0x8CA6 /* FRAMEBUFFER_BINDING (== DRAW_) */ || pname === 0x8CAA /* READ_FRAMEBUFFER_BINDING */ ||
                        pname === 0x8CA7 /* RENDERBUFFER_BINDING */ ||
                        pname === 0x8894 /* ARRAY_BUFFER_BINDING */ || pname === 0x8895 /* ELEMENT_ARRAY_BUFFER_BINDING */ ||
                        pname === 0x8C8F /* TRANSFORM_FEEDBACK_BUFFER_BINDING */ || pname === 0x8A28 /* UNIFORM_BUFFER_BINDING */ ||
                        pname === 0x88ED /* PIXEL_PACK_BUFFER_BINDING */ || pname === 0x88EF /* PIXEL_UNPACK_BUFFER_BINDING */ ||
                        pname === 0x8F36 /* COPY_READ_BUFFER_BINDING */ || pname === 0x8F37 /* COPY_WRITE_BUFFER_BINDING */ ||
                        pname === 0x85B5 /* VERTEX_ARRAY_BINDING */ || pname === 0x8069 /* TEXTURE_BINDING_2D */ ||
                        pname === 0x806A /* TEXTURE_BINDING_3D */ || pname === 0x8C1D /* TEXTURE_BINDING_2D_ARRAY */ ||
                        pname === 0x8514 /* TEXTURE_BINDING_CUBE_MAP */ || pname === 0x8919 /* SAMPLER_BINDING */ ||
                        pname === 0x8E25 /* TRANSFORM_FEEDBACK_BINDING */ || pname === 0x8B8D /* CURRENT_PROGRAM */) {
                        const obj = gl().getParameter(pname);
                        if (!obj) {
                            writeInt32(dataPtr, 0);
                            return;
                        }
                        let id = (obj.name | 0);
                        if (!id) {
                            const candidates = [
                                tables().framebuffers, tables().renderbuffers, tables().buffers,
                                tables().textures, tables().vaos, tables().programs,
                                tables().samplers, tables().transformFeedbacks,
                            ];
                            for (const table of candidates) {
                                for (let i = 1; i < table.length; i++) {
                                    if (table[i] === obj) {
                                        id = i;
                                        break;
                                    }
                                }
                                if (id)
                                    break;
                            }
                        }
                        writeInt32(dataPtr, id);
                        return;
                    }
                    const result = gl().getParameter(pname);
                    if (typeof result === "number") {
                        writeInt32(dataPtr, result | 0);
                    }
                    else if (typeof result === "boolean") {
                        writeInt32(dataPtr, result ? 1 : 0);
                    }
                    else if (result && typeof result.length === "number") {
                        for (let i = 0; i < result.length; i++) {
                            writeInt32(dataPtr + i * 4, result[i] | 0);
                        }
                    }
                    else {
                        writeInt32(dataPtr, 0);
                    }
                }
                static glGetError() {
                    return gl().getError();
                }
                static glViewport(x, y, width, height) {
                    gl().viewport(x, y, width, height);
                }
                static glEnable(cap) {
                    const fixed = WasmGLFunctions.fixedCaps[cap];
                    if (fixed) {
                        if (!fixed.alwaysOn) {
                            warnOnce("enable" + cap, `glEnable(${fixed.name}): not available on WebGL2; the call is ignored.`);
                        }
                        return;
                    }
                    gl().enable(cap);
                }
                static glDisable(cap) {
                    const fixed = WasmGLFunctions.fixedCaps[cap];
                    if (fixed) {
                        if (fixed.alwaysOn) {
                            warnOnce("disable" + cap, `glDisable(${fixed.name}): always enabled on WebGL2 and cannot be disabled; the call is ignored.`);
                        }
                        return;
                    }
                    gl().disable(cap);
                }
                static glClear(mask) { gl().clear(mask); }
                static glClearColor(r, g, b, a) { gl().clearColor(r, g, b, a); }
                static glDrawArrays(mode, first, count) {
                    const ctx = gl();
                    warnIfStencilMismatch(ctx);
                    ctx.drawArrays(mode, first, count);
                }
                static glDrawElements(mode, count, type, indicesPtr) {
                    const ctx = gl();
                    warnIfStencilMismatch(ctx);
                    ctx.drawElements(mode, count, type, indicesPtr);
                }
                static glPixelStorei(pname, param) { gl().pixelStorei(pname, param); }
                // ------------------------------------------------------------------------------------
                // Buffers
                // ------------------------------------------------------------------------------------
                static glGenBuffers(n, buffersPtr) {
                    const ctx = gl();
                    const t = tables();
                    for (let i = 0; i < n; i++) {
                        const buf = ctx.createBuffer();
                        const id = getNewId(t.buffers);
                        if (buf)
                            buf.name = id;
                        t.buffers[id] = buf;
                        writeUInt32(buffersPtr + i * 4, id);
                    }
                }
                static glDeleteBuffers(n, buffersPtr) {
                    const ctx = gl();
                    const t = tables();
                    const ids = readUInt32Array(buffersPtr, n);
                    for (let i = 0; i < n; i++) {
                        const id = ids[i];
                        const buf = t.buffers[id];
                        if (buf) {
                            ctx.deleteBuffer(buf);
                            t.buffers[id] = null;
                        }
                    }
                }
                static glBindBuffer(target, buffer) {
                    gl().bindBuffer(target, buffer === 0 ? null : tables().buffers[buffer]);
                }
                static glBufferData(target, size, dataPtr, usage) {
                    const ctx = gl();
                    if (dataPtr === 0) {
                        ctx.bufferData(target, size, usage);
                    }
                    else {
                        const HEAPU8 = window.Module.HEAPU8;
                        ctx.bufferData(target, HEAPU8.subarray(dataPtr, dataPtr + size), usage);
                    }
                }
                // ------------------------------------------------------------------------------------
                // Vertex arrays
                // ------------------------------------------------------------------------------------
                static glGenVertexArrays(n, arraysPtr) {
                    const ctx = gl();
                    const t = tables();
                    for (let i = 0; i < n; i++) {
                        const vao = ctx.createVertexArray();
                        const id = getNewId(t.vaos);
                        if (vao)
                            vao.name = id;
                        t.vaos[id] = vao;
                        writeUInt32(arraysPtr + i * 4, id);
                    }
                }
                static glDeleteVertexArrays(n, arraysPtr) {
                    const ctx = gl();
                    const t = tables();
                    const ids = readUInt32Array(arraysPtr, n);
                    for (let i = 0; i < n; i++) {
                        const id = ids[i];
                        const vao = t.vaos[id];
                        if (vao) {
                            ctx.deleteVertexArray(vao);
                            t.vaos[id] = null;
                        }
                    }
                }
                static glBindVertexArray(array) {
                    gl().bindVertexArray(array === 0 ? null : tables().vaos[array]);
                }
                static glVertexAttribPointer(index, size, type, normalized, stride, pointer) {
                    gl().vertexAttribPointer(index, size, type, normalized !== 0, stride, pointer);
                }
                static glEnableVertexAttribArray(index) { gl().enableVertexAttribArray(index); }
                static glDisableVertexAttribArray(index) { gl().disableVertexAttribArray(index); }
                // ------------------------------------------------------------------------------------
                // Textures
                // ------------------------------------------------------------------------------------
                static glGenTextures(n, texturesPtr) {
                    const ctx = gl();
                    const t = tables();
                    for (let i = 0; i < n; i++) {
                        const tex = ctx.createTexture();
                        const id = getNewId(t.textures);
                        if (tex)
                            tex.name = id;
                        t.textures[id] = tex;
                        writeUInt32(texturesPtr + i * 4, id);
                    }
                }
                static glDeleteTextures(n, texturesPtr) {
                    const ctx = gl();
                    const t = tables();
                    const ids = readUInt32Array(texturesPtr, n);
                    for (let i = 0; i < n; i++) {
                        const id = ids[i];
                        const tex = t.textures[id];
                        if (tex) {
                            ctx.deleteTexture(tex);
                            t.textures[id] = null;
                        }
                    }
                }
                static glBindTexture(target, texture) {
                    gl().bindTexture(target, texture === 0 ? null : tables().textures[texture]);
                }
                static glActiveTexture(texture) { gl().activeTexture(texture); }
                static glTexImage2D(target, level, internalformat, width, height, border, format, type, pixelsPtr) {
                    const ctx = gl();
                    // WebGL2's color-renderable list contains only sized internal formats (RGB8, RGBA8...).
                    // The framework passes the unsized RGB / RGBA which produces a texture that isn't
                    // framebuffer-renderable -> FRAMEBUFFER_INCOMPLETE_ATTACHMENT. Auto-promote to the
                    // matching sized format when type is UNSIGNED_BYTE (the only one we currently care
                    // about; extend if other types start needing FBO-renderable textures).
                    if (type === 0x1401 /* GL_UNSIGNED_BYTE */) {
                        if (internalformat === 0x1907 /* GL_RGB */)
                            internalformat = 0x8051 /* GL_RGB8 */;
                        else if (internalformat === 0x1908 /* GL_RGBA */)
                            internalformat = 0x8058 /* GL_RGBA8 */;
                    }
                    if (width === 0 || height === 0) {
                        console.warn(`WasmGLFunctions.glTexImage2D: zero-sized texture (${width}x${height}) - will likely cause FRAMEBUFFER_INCOMPLETE_ATTACHMENT.`);
                    }
                    if (unpackPboBound(ctx)) {
                        ctx.texImage2D(target, level, internalformat, width, height, border, format, type, pixelsPtr);
                    }
                    else if (pixelsPtr === 0) {
                        ctx.texImage2D(target, level, internalformat, width, height, border, format, type, null);
                    }
                    else {
                        const HEAPU8 = window.Module.HEAPU8;
                        // 32 bpp upper bound; texImage2D ignores trailing bytes once it has w*h*bpp.
                        const byteCount = width * height * 4;
                        ctx.texImage2D(target, level, internalformat, width, height, border, format, type, HEAPU8.subarray(pixelsPtr, pixelsPtr + byteCount));
                    }
                }
                static glTexParameteri(target, pname, param) {
                    gl().texParameteri(target, pname, param);
                }
                static glTexParameterIuiv(target, pname, paramsPtr) {
                    // WebGL2 doesn't expose the texParameterIuiv vector variant (it was desktop GL only).
                    // Silk.NET resolves gl.TexParameterI(target, pname, uint) here with a 1-element params
                    // buffer; forward the single value to the scalar texParameteri, which covers every
                    // pname GLCanvasElement uses (TEXTURE_MIN_FILTER, TEXTURE_MAG_FILTER, etc.).
                    const value = window.Module.HEAPU32[paramsPtr >> 2] | 0;
                    gl().texParameteri(target, pname, value);
                }
                static glReadBuffer(mode) { gl().readBuffer(mode); }
                static glReadPixels(x, y, width, height, format, type, pixelsPtr) {
                    const packCtx = gl();
                    if (packPboBound(packCtx)) {
                        // pixelsPtr is a byte offset into the bound PIXEL_PACK_BUFFER. No BGRA
                        // translation is possible on this path (the data never passes through here).
                        packCtx.readPixels(x, y, width, height, format, type, pixelsPtr);
                        return;
                    }
                    const HEAPU8 = window.Module.HEAPU8;
                    // WebGL2 doesn't accept BGRA in readPixels. GLCanvasElement.Render() asks for
                    // BGRA/UNSIGNED_BYTE so the bytes drop straight into the WriteableBitmap's BGRA
                    // buffer. Translate by reading RGBA and swapping R/B channels in place.
                    const isBgraByte = format === 0x80E1 /* GL_BGRA */ && type === 0x1401 /* GL_UNSIGNED_BYTE */;
                    const effectiveFormat = isBgraByte ? 0x1908 /* GL_RGBA */ : format;
                    const byteCount = width * height * 4;
                    const view = new Uint8Array(HEAPU8.buffer, pixelsPtr, byteCount);
                    gl().readPixels(x, y, width, height, effectiveFormat, type, view);
                    if (isBgraByte) {
                        for (let i = 0; i + 3 < byteCount; i += 4) {
                            const tmp = view[i];
                            view[i] = view[i + 2];
                            view[i + 2] = tmp;
                        }
                    }
                }
                // ------------------------------------------------------------------------------------
                // Framebuffers / renderbuffers
                // ------------------------------------------------------------------------------------
                static glGenFramebuffers(n, framebuffersPtr) {
                    const ctx = gl();
                    const t = tables();
                    for (let i = 0; i < n; i++) {
                        const fb = ctx.createFramebuffer();
                        const id = getNewId(t.framebuffers);
                        if (fb)
                            fb.name = id;
                        t.framebuffers[id] = fb;
                        writeUInt32(framebuffersPtr + i * 4, id);
                    }
                }
                static glDeleteFramebuffers(n, framebuffersPtr) {
                    const ctx = gl();
                    const t = tables();
                    const ids = readUInt32Array(framebuffersPtr, n);
                    for (let i = 0; i < n; i++) {
                        const id = ids[i];
                        const fb = t.framebuffers[id];
                        if (fb) {
                            ctx.deleteFramebuffer(fb);
                            t.framebuffers[id] = null;
                        }
                    }
                }
                static glBindFramebuffer(target, framebuffer) {
                    if (framebuffer === 0) {
                        gl().bindFramebuffer(target, null);
                        return;
                    }
                    // Desktop GL auto-creates FBOs on first bind for any unknown name; WebGL2 requires
                    // an explicit createFramebuffer() first. GLCanvasElement.FrameBufferDetails relies
                    // on the desktop semantics (creates an FBO via gl.GenBuffer, then binds the resulting
                    // VBO id as a framebuffer name and lets the impl create-on-bind). Emulate that here
                    // so the framework's existing pattern works unchanged.
                    const t = tables();
                    let fb = t.framebuffers[framebuffer];
                    if (!fb) {
                        fb = gl().createFramebuffer();
                        if (fb)
                            fb.name = framebuffer;
                        t.framebuffers[framebuffer] = fb;
                    }
                    gl().bindFramebuffer(target, fb);
                }
                static glCheckFramebufferStatus(target) {
                    const ctx = gl();
                    const status = ctx.checkFramebufferStatus(target);
                    if (status !== 0x8CD5 /* GL_FRAMEBUFFER_COMPLETE */) {
                        const statusNames = {
                            0x8CD6: "INCOMPLETE_ATTACHMENT",
                            0x8CD7: "INCOMPLETE_MISSING_ATTACHMENT",
                            0x8CD9: "INCOMPLETE_DIMENSIONS",
                            0x8CDD: "UNSUPPORTED",
                            0x8D56: "INCOMPLETE_MULTISAMPLE",
                            0x8DA8: "INCOMPLETE_LAYER_TARGETS",
                        };
                        const name = statusNames[status] || `0x${status.toString(16)}`;
                        const lastErr = ctx.getError();
                        console.warn(`WasmGLFunctions: framebuffer incomplete = ${name} (0x${status.toString(16)}), most recent gl.getError = 0x${lastErr.toString(16)}`);
                    }
                    return status;
                }
                static glFramebufferTexture2D(target, attachment, textarget, texture, level) {
                    gl().framebufferTexture2D(target, attachment, textarget, texture === 0 ? null : tables().textures[texture], level);
                }
                static glFramebufferRenderbuffer(target, attachment, renderbuffertarget, renderbuffer) {
                    gl().framebufferRenderbuffer(target, attachment, renderbuffertarget, renderbuffer === 0 ? null : tables().renderbuffers[renderbuffer]);
                }
                static glGenRenderbuffers(n, renderbuffersPtr) {
                    const ctx = gl();
                    const t = tables();
                    for (let i = 0; i < n; i++) {
                        const rb = ctx.createRenderbuffer();
                        const id = getNewId(t.renderbuffers);
                        if (rb)
                            rb.name = id;
                        t.renderbuffers[id] = rb;
                        writeUInt32(renderbuffersPtr + i * 4, id);
                    }
                }
                static glDeleteRenderbuffers(n, renderbuffersPtr) {
                    const ctx = gl();
                    const t = tables();
                    const ids = readUInt32Array(renderbuffersPtr, n);
                    for (let i = 0; i < n; i++) {
                        const id = ids[i];
                        const rb = t.renderbuffers[id];
                        if (rb) {
                            ctx.deleteRenderbuffer(rb);
                            t.renderbuffers[id] = null;
                        }
                    }
                }
                static glBindRenderbuffer(target, renderbuffer) {
                    gl().bindRenderbuffer(target, renderbuffer === 0 ? null : tables().renderbuffers[renderbuffer]);
                }
                static glRenderbufferStorage(target, internalformat, width, height) {
                    gl().renderbufferStorage(target, internalformat, width, height);
                }
                // ------------------------------------------------------------------------------------
                // Shaders / programs
                // ------------------------------------------------------------------------------------
                static glCreateShader(type) {
                    const ctx = gl();
                    const t = tables();
                    const sh = ctx.createShader(type);
                    if (!sh)
                        return 0;
                    const id = getNewId(t.shaders);
                    sh.name = id;
                    t.shaders[id] = sh;
                    return id;
                }
                static glDeleteShader(shader) {
                    const t = tables();
                    const sh = t.shaders[shader];
                    if (sh) {
                        gl().deleteShader(sh);
                        t.shaders[shader] = null;
                    }
                }
                static glShaderSource(shader, count, stringsPtr, lengthsPtr) {
                    const ctx = gl();
                    const t = tables();
                    const sh = t.shaders[shader];
                    if (!sh)
                        return;
                    const ptrs = readUInt32Array(stringsPtr, count);
                    const lens = lengthsPtr === 0 ? null : readUInt32Array(lengthsPtr, count);
                    let source = "";
                    for (let i = 0; i < count; i++) {
                        const len = lens ? (lens[i] | 0) : -1;
                        source += readCString(ptrs[i], len < 0 ? -1 : len);
                    }
                    ctx.shaderSource(sh, source);
                }
                static glCompileShader(shader) {
                    const sh = tables().shaders[shader];
                    if (sh)
                        gl().compileShader(sh);
                }
                static glGetShaderiv(shader, pname, paramsPtr) {
                    var _a, _b, _c, _d;
                    const sh = tables().shaders[shader];
                    if (!sh) {
                        writeInt32(paramsPtr, 0);
                        return;
                    }
                    // WebGL2 dropped the *_LENGTH pnames (strings are returned directly); compute them.
                    // Silk.NET's string-returning helpers (GetShaderInfoLog etc.) query these to size buffers.
                    if (pname === 0x8B84 /* INFO_LOG_LENGTH */) {
                        const len = (_b = (_a = gl().getShaderInfoLog(sh)) === null || _a === void 0 ? void 0 : _a.length) !== null && _b !== void 0 ? _b : 0;
                        writeInt32(paramsPtr, len === 0 ? 0 : len + 1);
                        return;
                    }
                    if (pname === 0x8B88 /* SHADER_SOURCE_LENGTH */) {
                        const len = (_d = (_c = gl().getShaderSource(sh)) === null || _c === void 0 ? void 0 : _c.length) !== null && _d !== void 0 ? _d : 0;
                        writeInt32(paramsPtr, len === 0 ? 0 : len + 1);
                        return;
                    }
                    const v = gl().getShaderParameter(sh, pname);
                    writeInt32(paramsPtr, typeof v === "boolean" ? (v ? 1 : 0) : (v | 0));
                }
                static glGetShaderInfoLog(shader, bufSize, lengthPtr, infoLogPtr) {
                    var _a;
                    const sh = tables().shaders[shader];
                    const log = sh ? ((_a = gl().getShaderInfoLog(sh)) !== null && _a !== void 0 ? _a : "") : "";
                    writeCString(infoLogPtr, bufSize, log, lengthPtr);
                }
                static glCreateProgram() {
                    const ctx = gl();
                    const t = tables();
                    const p = ctx.createProgram();
                    if (!p)
                        return 0;
                    const id = getNewId(t.programs);
                    p.name = id;
                    t.programs[id] = p;
                    return id;
                }
                static glDeleteProgram(program) {
                    const t = tables();
                    const p = t.programs[program];
                    if (p) {
                        gl().deleteProgram(p);
                        t.programs[program] = null;
                    }
                }
                static glAttachShader(program, shader) {
                    const t = tables();
                    const p = t.programs[program];
                    const sh = t.shaders[shader];
                    if (p && sh)
                        gl().attachShader(p, sh);
                }
                static glDetachShader(program, shader) {
                    const t = tables();
                    const p = t.programs[program];
                    const sh = t.shaders[shader];
                    if (p && sh)
                        gl().detachShader(p, sh);
                }
                static glLinkProgram(program) {
                    const p = tables().programs[program];
                    if (p)
                        gl().linkProgram(p);
                }
                static glGetProgramiv(program, pname, paramsPtr) {
                    var _a, _b;
                    const p = tables().programs[program];
                    if (!p) {
                        writeInt32(paramsPtr, 0);
                        return;
                    }
                    // WebGL2 dropped the *_LENGTH pnames (strings are returned directly); compute them.
                    // Silk.NET's string-returning helpers (GetActiveUniform etc.) query these to size buffers.
                    if (pname === 0x8B84 /* INFO_LOG_LENGTH */) {
                        const len = (_b = (_a = gl().getProgramInfoLog(p)) === null || _a === void 0 ? void 0 : _a.length) !== null && _b !== void 0 ? _b : 0;
                        writeInt32(paramsPtr, len === 0 ? 0 : len + 1);
                        return;
                    }
                    if (pname === 0x8B87 /* ACTIVE_UNIFORM_MAX_LENGTH */ || pname === 0x8B8A /* ACTIVE_ATTRIBUTE_MAX_LENGTH */) {
                        const ctx = gl();
                        const isUniform = pname === 0x8B87;
                        const count = ctx.getProgramParameter(p, isUniform ? ctx.ACTIVE_UNIFORMS : ctx.ACTIVE_ATTRIBUTES);
                        let max = 0;
                        for (let i = 0; i < count; i++) {
                            const info = isUniform ? ctx.getActiveUniform(p, i) : ctx.getActiveAttrib(p, i);
                            if (info)
                                max = Math.max(max, info.name.length);
                        }
                        writeInt32(paramsPtr, max === 0 ? 0 : max + 1);
                        return;
                    }
                    if (pname === 0x8C76 /* TRANSFORM_FEEDBACK_VARYING_MAX_LENGTH */) {
                        const ctx = gl();
                        const count = ctx.getProgramParameter(p, ctx.TRANSFORM_FEEDBACK_VARYINGS);
                        let max = 0;
                        for (let i = 0; i < count; i++) {
                            const info = ctx.getTransformFeedbackVarying(p, i);
                            if (info)
                                max = Math.max(max, info.name.length);
                        }
                        writeInt32(paramsPtr, max === 0 ? 0 : max + 1);
                        return;
                    }
                    const v = gl().getProgramParameter(p, pname);
                    writeInt32(paramsPtr, typeof v === "boolean" ? (v ? 1 : 0) : (v | 0));
                }
                static glGetProgramInfoLog(program, bufSize, lengthPtr, infoLogPtr) {
                    var _a;
                    const p = tables().programs[program];
                    const log = p ? ((_a = gl().getProgramInfoLog(p)) !== null && _a !== void 0 ? _a : "") : "";
                    writeCString(infoLogPtr, bufSize, log, lengthPtr);
                }
                static glUseProgram(program) {
                    gl().useProgram(program === 0 ? null : tables().programs[program]);
                }
                static glGetUniformLocation(program, namePtr) {
                    const t = tables();
                    const p = t.programs[program];
                    if (!p)
                        return -1;
                    const name = readCString(namePtr);
                    const loc = gl().getUniformLocation(p, name);
                    if (!loc)
                        return -1;
                    const id = getNewId(t.uniforms);
                    t.uniforms[id] = loc;
                    return id;
                }
                static glUniform1i(location, v0) {
                    const t = tables();
                    const loc = location < 0 ? null : t.uniforms[location];
                    if (loc)
                        gl().uniform1i(loc, v0);
                }
                static glUniform1f(location, v0) {
                    const t = tables();
                    const loc = location < 0 ? null : t.uniforms[location];
                    if (loc)
                        gl().uniform1f(loc, v0);
                }
                static glUniform4f(location, v0, v1, v2, v3) {
                    const t = tables();
                    const loc = location < 0 ? null : t.uniforms[location];
                    if (loc)
                        gl().uniform4f(loc, v0, v1, v2, v3);
                }
                // ------------------------------------------------------------------------------------
                // Per-fragment / framebuffer state
                // ------------------------------------------------------------------------------------
                static glBlendFunc(sfactor, dfactor) { gl().blendFunc(sfactor, dfactor); }
                static glBlendFuncSeparate(srcRGB, dstRGB, srcAlpha, dstAlpha) { gl().blendFuncSeparate(srcRGB, dstRGB, srcAlpha, dstAlpha); }
                static glBlendEquation(mode) { gl().blendEquation(mode); }
                static glBlendEquationSeparate(modeRGB, modeAlpha) { gl().blendEquationSeparate(modeRGB, modeAlpha); }
                static glBlendColor(r, g, b, a) { gl().blendColor(r, g, b, a); }
                static glDepthFunc(func) { gl().depthFunc(func); }
                static glDepthMask(flag) { gl().depthMask(flag !== 0); }
                static glDepthRangef(n, f) { gl().depthRange(n, f); }
                static glStencilFunc(func, ref, mask) {
                    const ctx = gl();
                    ctx.stencilFunc(func, ref, mask);
                    recordStencilMismatch(ctx);
                }
                static glStencilFuncSeparate(face, func, ref, mask) {
                    const ctx = gl();
                    ctx.stencilFuncSeparate(face, func, ref, mask);
                    recordStencilMismatch(ctx);
                }
                static glStencilMask(mask) {
                    const ctx = gl();
                    ctx.stencilMask(mask);
                    recordStencilMismatch(ctx);
                }
                static glStencilMaskSeparate(face, mask) {
                    const ctx = gl();
                    ctx.stencilMaskSeparate(face, mask);
                    recordStencilMismatch(ctx);
                }
                static glStencilOp(fail, zfail, zpass) { gl().stencilOp(fail, zfail, zpass); }
                static glStencilOpSeparate(face, sfail, dpfail, dppass) { gl().stencilOpSeparate(face, sfail, dpfail, dppass); }
                static glCullFace(mode) { gl().cullFace(mode); }
                static glFrontFace(mode) { gl().frontFace(mode); }
                static glScissor(x, y, width, height) { gl().scissor(x, y, width, height); }
                static glPolygonOffset(factor, units) { gl().polygonOffset(factor, units); }
                static glColorMask(red, green, blue, alpha) { gl().colorMask(red !== 0, green !== 0, blue !== 0, alpha !== 0); }
                static glLineWidth(width) { gl().lineWidth(width); }
                static glHint(target, mode) { gl().hint(target, mode); }
                static glFinish() { gl().finish(); }
                static glFlush() { gl().flush(); }
                static glSampleCoverage(value, invert) { gl().sampleCoverage(value, invert !== 0); }
                static glIsEnabled(cap) {
                    const fixed = WasmGLFunctions.fixedCaps[cap];
                    if (fixed)
                        return fixed.alwaysOn ? 1 : 0;
                    return gl().isEnabled(cap) ? 1 : 0;
                }
                static glIsBuffer(buffer) {
                    const obj = buffer === 0 ? null : tables().buffers[buffer];
                    return obj && gl().isBuffer(obj) ? 1 : 0;
                }
                static glIsFramebuffer(framebuffer) {
                    const obj = framebuffer === 0 ? null : tables().framebuffers[framebuffer];
                    return obj && gl().isFramebuffer(obj) ? 1 : 0;
                }
                static glIsProgram(program) {
                    const obj = program === 0 ? null : tables().programs[program];
                    return obj && gl().isProgram(obj) ? 1 : 0;
                }
                static glIsRenderbuffer(renderbuffer) {
                    const obj = renderbuffer === 0 ? null : tables().renderbuffers[renderbuffer];
                    return obj && gl().isRenderbuffer(obj) ? 1 : 0;
                }
                static glIsShader(shader) {
                    const obj = shader === 0 ? null : tables().shaders[shader];
                    return obj && gl().isShader(obj) ? 1 : 0;
                }
                static glIsTexture(texture) {
                    const obj = texture === 0 ? null : tables().textures[texture];
                    return obj && gl().isTexture(obj) ? 1 : 0;
                }
                static glIsVertexArray(array) {
                    const obj = array === 0 ? null : tables().vaos[array];
                    return obj && gl().isVertexArray(obj) ? 1 : 0;
                }
                static glGetBooleanv(pname, dataPtr) {
                    const result = gl().getParameter(pname);
                    const HEAPU8 = window.Module.HEAPU8;
                    if (typeof result === "boolean") {
                        HEAPU8[dataPtr] = result ? 1 : 0;
                    }
                    else if (typeof result === "number") {
                        HEAPU8[dataPtr] = result !== 0 ? 1 : 0;
                    }
                    else if (result && typeof result.length === "number") {
                        for (let i = 0; i < result.length; i++) {
                            HEAPU8[dataPtr + i] = result[i] ? 1 : 0;
                        }
                    }
                    else {
                        HEAPU8[dataPtr] = 0;
                    }
                }
                static glGetFloatv(pname, dataPtr) {
                    const result = gl().getParameter(pname);
                    const HEAPF32 = window.Module.HEAPF32;
                    if (typeof result === "number") {
                        HEAPF32[dataPtr >> 2] = result;
                    }
                    else if (result && typeof result.length === "number") {
                        for (let i = 0; i < result.length; i++) {
                            HEAPF32[(dataPtr >> 2) + i] = result[i];
                        }
                    }
                    else {
                        HEAPF32[dataPtr >> 2] = 0;
                    }
                }
                // ------------------------------------------------------------------------------------
                // Uniforms (scalar / vector / matrix / introspection)
                // ------------------------------------------------------------------------------------
                static uniformLoc(location) {
                    return location < 0 ? null : tables().uniforms[location];
                }
                static glUniform2i(location, v0, v1) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform2i(loc, v0, v1); }
                static glUniform3i(location, v0, v1, v2) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform3i(loc, v0, v1, v2); }
                static glUniform4i(location, v0, v1, v2, v3) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform4i(loc, v0, v1, v2, v3); }
                static glUniform2f(location, v0, v1) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform2f(loc, v0, v1); }
                static glUniform3f(location, v0, v1, v2) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform3f(loc, v0, v1, v2); }
                static glUniform1ui(location, v0) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform1ui(loc, v0); }
                static glUniform2ui(location, v0, v1) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform2ui(loc, v0, v1); }
                static glUniform3ui(location, v0, v1, v2) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform3ui(loc, v0, v1, v2); }
                static glUniform4ui(location, v0, v1, v2, v3) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform4ui(loc, v0, v1, v2, v3); }
                // Vector overloads: the JS WebGL2 API accepts typed array views with offset/length.
                // We slice() to a fresh array so wasm heap re-growth (which can detach views) doesn't
                // cause the runtime to throw during the call.
                static glUniform1iv(location, count, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform1iv(loc, new Int32Array(window.Module.HEAP32.buffer, valuePtr, count).slice()); }
                static glUniform2iv(location, count, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform2iv(loc, new Int32Array(window.Module.HEAP32.buffer, valuePtr, count * 2).slice()); }
                static glUniform3iv(location, count, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform3iv(loc, new Int32Array(window.Module.HEAP32.buffer, valuePtr, count * 3).slice()); }
                static glUniform4iv(location, count, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform4iv(loc, new Int32Array(window.Module.HEAP32.buffer, valuePtr, count * 4).slice()); }
                static glUniform1fv(location, count, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform1fv(loc, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, count).slice()); }
                static glUniform2fv(location, count, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform2fv(loc, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, count * 2).slice()); }
                static glUniform3fv(location, count, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform3fv(loc, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, count * 3).slice()); }
                static glUniform4fv(location, count, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform4fv(loc, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, count * 4).slice()); }
                static glUniform1uiv(location, count, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform1uiv(loc, new Uint32Array(window.Module.HEAPU32.buffer, valuePtr, count).slice()); }
                static glUniform2uiv(location, count, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform2uiv(loc, new Uint32Array(window.Module.HEAPU32.buffer, valuePtr, count * 2).slice()); }
                static glUniform3uiv(location, count, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform3uiv(loc, new Uint32Array(window.Module.HEAPU32.buffer, valuePtr, count * 3).slice()); }
                static glUniform4uiv(location, count, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniform4uiv(loc, new Uint32Array(window.Module.HEAPU32.buffer, valuePtr, count * 4).slice()); }
                static glUniformMatrix2fv(location, count, transpose, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniformMatrix2fv(loc, transpose !== 0, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, count * 4).slice()); }
                static glUniformMatrix3fv(location, count, transpose, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniformMatrix3fv(loc, transpose !== 0, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, count * 9).slice()); }
                static glUniformMatrix4fv(location, count, transpose, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniformMatrix4fv(loc, transpose !== 0, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, count * 16).slice()); }
                static glUniformMatrix2x3fv(location, count, transpose, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniformMatrix2x3fv(loc, transpose !== 0, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, count * 6).slice()); }
                static glUniformMatrix3x2fv(location, count, transpose, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniformMatrix3x2fv(loc, transpose !== 0, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, count * 6).slice()); }
                static glUniformMatrix2x4fv(location, count, transpose, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniformMatrix2x4fv(loc, transpose !== 0, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, count * 8).slice()); }
                static glUniformMatrix4x2fv(location, count, transpose, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniformMatrix4x2fv(loc, transpose !== 0, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, count * 8).slice()); }
                static glUniformMatrix3x4fv(location, count, transpose, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniformMatrix3x4fv(loc, transpose !== 0, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, count * 12).slice()); }
                static glUniformMatrix4x3fv(location, count, transpose, valuePtr) { const loc = WasmGLFunctions.uniformLoc(location); if (loc)
                    gl().uniformMatrix4x3fv(loc, transpose !== 0, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, count * 12).slice()); }
                static glGetUniformfv(program, location, paramsPtr) {
                    const p = tables().programs[program];
                    const loc = WasmGLFunctions.uniformLoc(location);
                    if (!p || !loc)
                        return;
                    const v = gl().getUniform(p, loc);
                    const HEAPF32 = window.Module.HEAPF32;
                    if (typeof v === "number")
                        HEAPF32[paramsPtr >> 2] = v;
                    else if (v && typeof v.length === "number") {
                        for (let i = 0; i < v.length; i++)
                            HEAPF32[(paramsPtr >> 2) + i] = v[i];
                    }
                }
                static glGetUniformiv(program, location, paramsPtr) {
                    const p = tables().programs[program];
                    const loc = WasmGLFunctions.uniformLoc(location);
                    if (!p || !loc)
                        return;
                    const v = gl().getUniform(p, loc);
                    const HEAP32 = window.Module.HEAP32;
                    if (typeof v === "number")
                        HEAP32[paramsPtr >> 2] = v | 0;
                    else if (typeof v === "boolean")
                        HEAP32[paramsPtr >> 2] = v ? 1 : 0;
                    else if (v && typeof v.length === "number") {
                        for (let i = 0; i < v.length; i++)
                            HEAP32[(paramsPtr >> 2) + i] = v[i] | 0;
                    }
                }
                static glGetUniformuiv(program, location, paramsPtr) {
                    const p = tables().programs[program];
                    const loc = WasmGLFunctions.uniformLoc(location);
                    if (!p || !loc)
                        return;
                    const v = gl().getUniform(p, loc);
                    const HEAPU32 = window.Module.HEAPU32;
                    if (typeof v === "number")
                        HEAPU32[paramsPtr >> 2] = v >>> 0;
                    else if (v && typeof v.length === "number") {
                        for (let i = 0; i < v.length; i++)
                            HEAPU32[(paramsPtr >> 2) + i] = v[i] >>> 0;
                    }
                }
                static glGetActiveAttrib(program, index, bufSize, lengthPtr, sizePtr, typePtr, namePtr) {
                    const p = tables().programs[program];
                    if (!p)
                        return;
                    const info = gl().getActiveAttrib(p, index);
                    if (!info)
                        return;
                    writeInt32(sizePtr, info.size);
                    writeInt32(typePtr, info.type);
                    writeCString(namePtr, bufSize, info.name, lengthPtr);
                }
                static glGetActiveUniform(program, index, bufSize, lengthPtr, sizePtr, typePtr, namePtr) {
                    const p = tables().programs[program];
                    if (!p)
                        return;
                    const info = gl().getActiveUniform(p, index);
                    if (!info)
                        return;
                    writeInt32(sizePtr, info.size);
                    writeInt32(typePtr, info.type);
                    writeCString(namePtr, bufSize, info.name, lengthPtr);
                }
                static glGetAttribLocation(program, namePtr) {
                    const p = tables().programs[program];
                    if (!p)
                        return -1;
                    return gl().getAttribLocation(p, readCString(namePtr));
                }
                static glBindAttribLocation(program, index, namePtr) {
                    const p = tables().programs[program];
                    if (!p)
                        return;
                    gl().bindAttribLocation(p, index, readCString(namePtr));
                }
                static glValidateProgram(program) {
                    const p = tables().programs[program];
                    if (p)
                        gl().validateProgram(p);
                }
                static glGetShaderSource(shader, bufSize, lengthPtr, sourcePtr) {
                    var _a;
                    const sh = tables().shaders[shader];
                    const src = sh ? ((_a = gl().getShaderSource(sh)) !== null && _a !== void 0 ? _a : "") : "";
                    writeCString(sourcePtr, bufSize, src, lengthPtr);
                }
                static glGetFragDataLocation(program, namePtr) {
                    const p = tables().programs[program];
                    if (!p)
                        return -1;
                    return gl().getFragDataLocation(p, readCString(namePtr));
                }
                static glGetUniformBlockIndex(program, namePtr) {
                    const p = tables().programs[program];
                    if (!p)
                        return 0xFFFFFFFF | 0; // GL_INVALID_INDEX
                    return gl().getUniformBlockIndex(p, readCString(namePtr));
                }
                static glUniformBlockBinding(program, uniformBlockIndex, uniformBlockBinding) {
                    const p = tables().programs[program];
                    if (p)
                        gl().uniformBlockBinding(p, uniformBlockIndex, uniformBlockBinding);
                }
                static glGetActiveUniformBlockiv(program, uniformBlockIndex, pname, paramsPtr) {
                    const p = tables().programs[program];
                    if (!p)
                        return;
                    const v = gl().getActiveUniformBlockParameter(p, uniformBlockIndex, pname);
                    const HEAP32 = window.Module.HEAP32;
                    if (typeof v === "number")
                        HEAP32[paramsPtr >> 2] = v | 0;
                    else if (typeof v === "boolean")
                        HEAP32[paramsPtr >> 2] = v ? 1 : 0;
                    else if (v && typeof v.length === "number") {
                        for (let i = 0; i < v.length; i++)
                            HEAP32[(paramsPtr >> 2) + i] = v[i] | 0;
                    }
                }
                static glGetActiveUniformBlockName(program, uniformBlockIndex, bufSize, lengthPtr, namePtr) {
                    var _a;
                    const p = tables().programs[program];
                    const name = p ? ((_a = gl().getActiveUniformBlockName(p, uniformBlockIndex)) !== null && _a !== void 0 ? _a : "") : "";
                    writeCString(namePtr, bufSize, name, lengthPtr);
                }
                static glGetUniformIndices(program, uniformCount, uniformNamesPtr, uniformIndicesPtr) {
                    var _a;
                    const p = tables().programs[program];
                    if (!p)
                        return;
                    const ptrs = readUInt32Array(uniformNamesPtr, uniformCount);
                    const names = [];
                    for (let i = 0; i < uniformCount; i++)
                        names.push(readCString(ptrs[i]));
                    // getUniformIndices returns Iterable<GLuint> in the .d.ts; widen to any for indexed access.
                    const indices = gl().getUniformIndices(p, names);
                    const HEAPU32 = window.Module.HEAPU32;
                    for (let i = 0; i < uniformCount; i++)
                        HEAPU32[(uniformIndicesPtr >> 2) + i] = ((_a = indices === null || indices === void 0 ? void 0 : indices[i]) !== null && _a !== void 0 ? _a : 0xFFFFFFFF) >>> 0;
                }
                static glGetActiveUniformsiv(program, uniformCount, uniformIndicesPtr, pname, paramsPtr) {
                    var _a;
                    const p = tables().programs[program];
                    if (!p)
                        return;
                    const indices = readUInt32Array(uniformIndicesPtr, uniformCount);
                    // getActiveUniforms returns Iterable<...>; widen to any.
                    const values = gl().getActiveUniforms(p, Array.from(indices), pname);
                    const HEAP32 = window.Module.HEAP32;
                    for (let i = 0; i < uniformCount; i++) {
                        const v = (_a = values === null || values === void 0 ? void 0 : values[i]) !== null && _a !== void 0 ? _a : 0;
                        HEAP32[(paramsPtr >> 2) + i] = (typeof v === "boolean" ? (v ? 1 : 0) : v) | 0;
                    }
                }
                // ------------------------------------------------------------------------------------
                // Buffers (extras beyond core)
                // ------------------------------------------------------------------------------------
                static glBufferSubData(target, offset, size, dataPtr) {
                    const HEAPU8 = window.Module.HEAPU8;
                    gl().bufferSubData(target, offset, HEAPU8.subarray(dataPtr, dataPtr + size));
                }
                static glCopyBufferSubData(readTarget, writeTarget, readOffset, writeOffset, size) {
                    gl().copyBufferSubData(readTarget, writeTarget, readOffset, writeOffset, size);
                }
                static glBindBufferBase(target, index, buffer) {
                    gl().bindBufferBase(target, index, buffer === 0 ? null : tables().buffers[buffer]);
                }
                static glBindBufferRange(target, index, buffer, offset, size) {
                    gl().bindBufferRange(target, index, buffer === 0 ? null : tables().buffers[buffer], offset, size);
                }
                static glGetBufferSubData(target, offset, size, dataPtr) {
                    const HEAPU8 = window.Module.HEAPU8;
                    gl().getBufferSubData(target, offset, HEAPU8.subarray(dataPtr, dataPtr + size));
                }
                static glGetBufferParameteriv(target, pname, paramsPtr) {
                    const v = gl().getBufferParameter(target, pname);
                    writeInt32(paramsPtr, typeof v === "number" ? (v | 0) : 0);
                }
                // ------------------------------------------------------------------------------------
                // Vertex attribute set/get variants
                // ------------------------------------------------------------------------------------
                static glVertexAttrib1f(index, v0) { gl().vertexAttrib1f(index, v0); }
                static glVertexAttrib2f(index, v0, v1) { gl().vertexAttrib2f(index, v0, v1); }
                static glVertexAttrib3f(index, v0, v1, v2) { gl().vertexAttrib3f(index, v0, v1, v2); }
                static glVertexAttrib4f(index, v0, v1, v2, v3) { gl().vertexAttrib4f(index, v0, v1, v2, v3); }
                static glVertexAttrib1fv(index, vPtr) { gl().vertexAttrib1fv(index, new Float32Array(window.Module.HEAPF32.buffer, vPtr, 1).slice()); }
                static glVertexAttrib2fv(index, vPtr) { gl().vertexAttrib2fv(index, new Float32Array(window.Module.HEAPF32.buffer, vPtr, 2).slice()); }
                static glVertexAttrib3fv(index, vPtr) { gl().vertexAttrib3fv(index, new Float32Array(window.Module.HEAPF32.buffer, vPtr, 3).slice()); }
                static glVertexAttrib4fv(index, vPtr) { gl().vertexAttrib4fv(index, new Float32Array(window.Module.HEAPF32.buffer, vPtr, 4).slice()); }
                static glVertexAttribI4i(index, x, y, z, w) { gl().vertexAttribI4i(index, x, y, z, w); }
                static glVertexAttribI4ui(index, x, y, z, w) { gl().vertexAttribI4ui(index, x, y, z, w); }
                static glVertexAttribI4iv(index, vPtr) { gl().vertexAttribI4iv(index, new Int32Array(window.Module.HEAP32.buffer, vPtr, 4).slice()); }
                static glVertexAttribI4uiv(index, vPtr) { gl().vertexAttribI4uiv(index, new Uint32Array(window.Module.HEAPU32.buffer, vPtr, 4).slice()); }
                static glVertexAttribIPointer(index, size, type, stride, pointer) {
                    gl().vertexAttribIPointer(index, size, type, stride, pointer);
                }
                static glVertexAttribDivisor(index, divisor) { gl().vertexAttribDivisor(index, divisor); }
                static glGetVertexAttribfv(index, pname, paramsPtr) {
                    const v = gl().getVertexAttrib(index, pname);
                    const HEAPF32 = window.Module.HEAPF32;
                    if (typeof v === "number")
                        HEAPF32[paramsPtr >> 2] = v;
                    else if (v && typeof v.length === "number")
                        for (let i = 0; i < v.length; i++)
                            HEAPF32[(paramsPtr >> 2) + i] = v[i];
                }
                static glGetVertexAttribiv(index, pname, paramsPtr) {
                    const v = gl().getVertexAttrib(index, pname);
                    const HEAP32 = window.Module.HEAP32;
                    if (typeof v === "number")
                        HEAP32[paramsPtr >> 2] = v | 0;
                    else if (typeof v === "boolean")
                        HEAP32[paramsPtr >> 2] = v ? 1 : 0;
                    else if (v && typeof v.length === "number")
                        for (let i = 0; i < v.length; i++)
                            HEAP32[(paramsPtr >> 2) + i] = v[i] | 0;
                }
                static glGetVertexAttribIiv(index, pname, paramsPtr) { WasmGLFunctions.glGetVertexAttribiv(index, pname, paramsPtr); }
                static glGetVertexAttribIuiv(index, pname, paramsPtr) {
                    const v = gl().getVertexAttrib(index, pname);
                    const HEAPU32 = window.Module.HEAPU32;
                    if (typeof v === "number")
                        HEAPU32[paramsPtr >> 2] = v >>> 0;
                    else if (v && typeof v.length === "number")
                        for (let i = 0; i < v.length; i++)
                            HEAPU32[(paramsPtr >> 2) + i] = v[i] >>> 0;
                }
                static glGetVertexAttribPointerv(index, pname, pointerPtr) {
                    const v = gl().getVertexAttribOffset(index, pname);
                    writeInt32(pointerPtr, v | 0);
                }
                // ------------------------------------------------------------------------------------
                // Textures (extras)
                // ------------------------------------------------------------------------------------
                static glTexParameterf(target, pname, param) { gl().texParameterf(target, pname, param); }
                static glTexParameterfv(target, pname, paramsPtr) {
                    const v = window.Module.HEAPF32[paramsPtr >> 2];
                    gl().texParameterf(target, pname, v);
                }
                static glTexParameteriv(target, pname, paramsPtr) {
                    const v = window.Module.HEAP32[paramsPtr >> 2];
                    gl().texParameteri(target, pname, v);
                }
                static glGenerateMipmap(target) { gl().generateMipmap(target); }
                static glCopyTexImage2D(target, level, internalformat, x, y, width, height, border) {
                    gl().copyTexImage2D(target, level, internalformat, x, y, width, height, border);
                }
                static glCopyTexSubImage2D(target, level, xoffset, yoffset, x, y, width, height) {
                    gl().copyTexSubImage2D(target, level, xoffset, yoffset, x, y, width, height);
                }
                static glTexStorage2D(target, levels, internalformat, width, height) {
                    gl().texStorage2D(target, levels, internalformat, width, height);
                }
                static glTexStorage3D(target, levels, internalformat, width, height, depth) {
                    gl().texStorage3D(target, levels, internalformat, width, height, depth);
                }
                static glCompressedTexImage2D(target, level, internalformat, width, height, border, imageSize, dataPtr) {
                    const ctx = gl();
                    if (unpackPboBound(ctx)) {
                        ctx.compressedTexImage2D(target, level, internalformat, width, height, border, imageSize, dataPtr);
                        return;
                    }
                    const HEAPU8 = window.Module.HEAPU8;
                    ctx.compressedTexImage2D(target, level, internalformat, width, height, border, HEAPU8.subarray(dataPtr, dataPtr + imageSize));
                }
                static glGetTexParameterfv(target, pname, paramsPtr) {
                    const v = gl().getTexParameter(target, pname);
                    window.Module.HEAPF32[paramsPtr >> 2] = typeof v === "number" ? v : 0;
                }
                static glGetTexParameteriv(target, pname, paramsPtr) {
                    const v = gl().getTexParameter(target, pname);
                    writeInt32(paramsPtr, typeof v === "number" ? (v | 0) : (v ? 1 : 0));
                }
                static glGetInternalformativ(target, internalformat, pname, bufSize, paramsPtr) {
                    // WebGL2 spec returns Int32Array but lib.dom.d.ts types it as Iterable<number>; cast through any.
                    const v = gl().getInternalformatParameter(target, internalformat, pname);
                    if (!v)
                        return;
                    const HEAP32 = window.Module.HEAP32;
                    const len = Math.min(bufSize, v.length);
                    for (let i = 0; i < len; i++)
                        HEAP32[(paramsPtr >> 2) + i] = v[i] | 0;
                }
                // ------------------------------------------------------------------------------------
                // Framebuffers (extras)
                // ------------------------------------------------------------------------------------
                static glDrawBuffers(n, bufsPtr) {
                    const HEAP32 = window.Module.HEAP32;
                    const arr = [];
                    for (let i = 0; i < n; i++)
                        arr.push(HEAP32[(bufsPtr >> 2) + i]);
                    gl().drawBuffers(arr);
                }
                static glClearBufferiv(buffer, drawbuffer, valuePtr) {
                    gl().clearBufferiv(buffer, drawbuffer, new Int32Array(window.Module.HEAP32.buffer, valuePtr, 4).slice());
                }
                static glClearBufferuiv(buffer, drawbuffer, valuePtr) {
                    gl().clearBufferuiv(buffer, drawbuffer, new Uint32Array(window.Module.HEAPU32.buffer, valuePtr, 4).slice());
                }
                static glClearBufferfv(buffer, drawbuffer, valuePtr) {
                    gl().clearBufferfv(buffer, drawbuffer, new Float32Array(window.Module.HEAPF32.buffer, valuePtr, 4).slice());
                }
                static glClearBufferfi(buffer, drawbuffer, depth, stencil) {
                    gl().clearBufferfi(buffer, drawbuffer, depth, stencil);
                }
                static glRenderbufferStorageMultisample(target, samples, internalformat, width, height) {
                    gl().renderbufferStorageMultisample(target, samples, internalformat, width, height);
                }
                static glFramebufferTextureLayer(target, attachment, texture, level, layer) {
                    gl().framebufferTextureLayer(target, attachment, texture === 0 ? null : tables().textures[texture], level, layer);
                }
                static glInvalidateFramebuffer(target, numAttachments, attachmentsPtr) {
                    const HEAP32 = window.Module.HEAP32;
                    const arr = [];
                    for (let i = 0; i < numAttachments; i++)
                        arr.push(HEAP32[(attachmentsPtr >> 2) + i]);
                    gl().invalidateFramebuffer(target, arr);
                }
                static glInvalidateSubFramebuffer(target, numAttachments, attachmentsPtr, x, y, width, height) {
                    const HEAP32 = window.Module.HEAP32;
                    const arr = [];
                    for (let i = 0; i < numAttachments; i++)
                        arr.push(HEAP32[(attachmentsPtr >> 2) + i]);
                    gl().invalidateSubFramebuffer(target, arr, x, y, width, height);
                }
                static glGetFramebufferAttachmentParameteriv(target, attachment, pname, paramsPtr) {
                    const v = gl().getFramebufferAttachmentParameter(target, attachment, pname);
                    writeInt32(paramsPtr, typeof v === "number" ? (v | 0) : (v && typeof v.name === "number" ? v.name : 0));
                }
                static glGetRenderbufferParameteriv(target, pname, paramsPtr) {
                    const v = gl().getRenderbufferParameter(target, pname);
                    writeInt32(paramsPtr, typeof v === "number" ? (v | 0) : 0);
                }
                static glClearDepthf(d) { gl().clearDepth(d); }
                static glClearStencil(s) { gl().clearStencil(s); }
                // ------------------------------------------------------------------------------------
                // Drawing variants
                // ------------------------------------------------------------------------------------
                static glDrawArraysInstanced(mode, first, count, instanceCount) {
                    const ctx = gl();
                    warnIfStencilMismatch(ctx);
                    ctx.drawArraysInstanced(mode, first, count, instanceCount);
                }
                static glDrawElementsInstanced(mode, count, type, indicesPtr, instanceCount) {
                    const ctx = gl();
                    warnIfStencilMismatch(ctx);
                    ctx.drawElementsInstanced(mode, count, type, indicesPtr, instanceCount);
                }
                static glDrawRangeElements(mode, start, end, count, type, indicesPtr) {
                    const ctx = gl();
                    warnIfStencilMismatch(ctx);
                    ctx.drawRangeElements(mode, start, end, count, type, indicesPtr);
                }
                // ------------------------------------------------------------------------------------
                // Samplers
                // ------------------------------------------------------------------------------------
                static glGenSamplers(count, samplersPtr) {
                    const ctx = gl();
                    const t = tables();
                    for (let i = 0; i < count; i++) {
                        const s = ctx.createSampler();
                        const id = getNewId(t.samplers);
                        if (s)
                            s.name = id;
                        t.samplers[id] = s;
                        writeUInt32(samplersPtr + i * 4, id);
                    }
                }
                static glDeleteSamplers(count, samplersPtr) {
                    const ctx = gl();
                    const t = tables();
                    const ids = readUInt32Array(samplersPtr, count);
                    for (let i = 0; i < count; i++) {
                        const s = t.samplers[ids[i]];
                        if (s) {
                            ctx.deleteSampler(s);
                            t.samplers[ids[i]] = null;
                        }
                    }
                }
                static glIsSampler(sampler) {
                    const obj = sampler === 0 ? null : tables().samplers[sampler];
                    return obj && gl().isSampler(obj) ? 1 : 0;
                }
                static glBindSampler(unit, sampler) {
                    gl().bindSampler(unit, sampler === 0 ? null : tables().samplers[sampler]);
                }
                static glSamplerParameteri(sampler, pname, param) {
                    const s = tables().samplers[sampler];
                    if (s)
                        gl().samplerParameteri(s, pname, param);
                }
                static glSamplerParameterf(sampler, pname, param) {
                    const s = tables().samplers[sampler];
                    if (s)
                        gl().samplerParameterf(s, pname, param);
                }
                static glSamplerParameteriv(sampler, pname, paramsPtr) {
                    const s = tables().samplers[sampler];
                    if (!s)
                        return;
                    const v = window.Module.HEAP32[paramsPtr >> 2];
                    gl().samplerParameteri(s, pname, v);
                }
                static glSamplerParameterfv(sampler, pname, paramsPtr) {
                    const s = tables().samplers[sampler];
                    if (!s)
                        return;
                    const v = window.Module.HEAPF32[paramsPtr >> 2];
                    gl().samplerParameterf(s, pname, v);
                }
                static glGetSamplerParameteriv(sampler, pname, paramsPtr) {
                    const s = tables().samplers[sampler];
                    if (!s)
                        return;
                    const v = gl().getSamplerParameter(s, pname);
                    writeInt32(paramsPtr, typeof v === "number" ? (v | 0) : 0);
                }
                static glGetSamplerParameterfv(sampler, pname, paramsPtr) {
                    const s = tables().samplers[sampler];
                    if (!s)
                        return;
                    const v = gl().getSamplerParameter(s, pname);
                    window.Module.HEAPF32[paramsPtr >> 2] = typeof v === "number" ? v : 0;
                }
                // ------------------------------------------------------------------------------------
                // Queries
                // ------------------------------------------------------------------------------------
                static glGenQueries(n, idsPtr) {
                    const ctx = gl();
                    const t = tables();
                    for (let i = 0; i < n; i++) {
                        const q = ctx.createQuery();
                        const id = getNewId(t.queries);
                        if (q)
                            q.name = id;
                        t.queries[id] = q;
                        writeUInt32(idsPtr + i * 4, id);
                    }
                }
                static glDeleteQueries(n, idsPtr) {
                    const ctx = gl();
                    const t = tables();
                    const ids = readUInt32Array(idsPtr, n);
                    for (let i = 0; i < n; i++) {
                        const q = t.queries[ids[i]];
                        if (q) {
                            ctx.deleteQuery(q);
                            t.queries[ids[i]] = null;
                        }
                    }
                }
                static glIsQuery(id) {
                    const obj = id === 0 ? null : tables().queries[id];
                    return obj && gl().isQuery(obj) ? 1 : 0;
                }
                static glBeginQuery(target, id) {
                    const q = tables().queries[id];
                    if (q)
                        gl().beginQuery(target, q);
                }
                static glEndQuery(target) { gl().endQuery(target); }
                static glGetQueryiv(target, pname, paramsPtr) {
                    const v = gl().getQuery(target, pname);
                    writeInt32(paramsPtr, v && typeof v.name === "number" ? v.name : 0);
                }
                static glGetQueryObjectuiv(id, pname, paramsPtr) {
                    const q = tables().queries[id];
                    if (!q)
                        return;
                    const v = gl().getQueryParameter(q, pname);
                    writeUInt32(paramsPtr, typeof v === "number" ? (v >>> 0) : (v ? 1 : 0));
                }
                // ------------------------------------------------------------------------------------
                // Sync objects
                // ------------------------------------------------------------------------------------
                static glFenceSync(condition, flags) {
                    const ctx = gl();
                    const t = tables();
                    const s = ctx.fenceSync(condition, flags);
                    if (!s)
                        return 0;
                    const id = getNewId(t.syncs);
                    s.name = id;
                    t.syncs[id] = s;
                    return id;
                }
                static glIsSync(sync) {
                    const obj = sync === 0 ? null : tables().syncs[sync];
                    return obj && gl().isSync(obj) ? 1 : 0;
                }
                static glDeleteSync(sync) {
                    const t = tables();
                    const s = t.syncs[sync];
                    if (s) {
                        gl().deleteSync(s);
                        t.syncs[sync] = null;
                    }
                }
                static glClientWaitSync(sync, flags, timeout) {
                    const s = tables().syncs[sync];
                    return s ? gl().clientWaitSync(s, flags, timeout) : 0x911A; // GL_WAIT_FAILED
                }
                static glWaitSync(sync, flags, timeout) {
                    const s = tables().syncs[sync];
                    if (s)
                        gl().waitSync(s, flags, timeout);
                }
                static glGetSynciv(sync, pname, bufSize, lengthPtr, valuesPtr) {
                    const s = tables().syncs[sync];
                    if (!s || bufSize <= 0)
                        return;
                    const v = gl().getSyncParameter(s, pname);
                    writeInt32(valuesPtr, typeof v === "number" ? (v | 0) : 0);
                    if (lengthPtr !== 0)
                        writeInt32(lengthPtr, 1);
                }
                // ------------------------------------------------------------------------------------
                // Transform feedback
                // ------------------------------------------------------------------------------------
                static glGenTransformFeedbacks(n, idsPtr) {
                    const ctx = gl();
                    const t = tables();
                    for (let i = 0; i < n; i++) {
                        const tf = ctx.createTransformFeedback();
                        const id = getNewId(t.transformFeedbacks);
                        if (tf)
                            tf.name = id;
                        t.transformFeedbacks[id] = tf;
                        writeUInt32(idsPtr + i * 4, id);
                    }
                }
                static glDeleteTransformFeedbacks(n, idsPtr) {
                    const ctx = gl();
                    const t = tables();
                    const ids = readUInt32Array(idsPtr, n);
                    for (let i = 0; i < n; i++) {
                        const tf = t.transformFeedbacks[ids[i]];
                        if (tf) {
                            ctx.deleteTransformFeedback(tf);
                            t.transformFeedbacks[ids[i]] = null;
                        }
                    }
                }
                static glIsTransformFeedback(id) {
                    const obj = id === 0 ? null : tables().transformFeedbacks[id];
                    return obj && gl().isTransformFeedback(obj) ? 1 : 0;
                }
                static glBindTransformFeedback(target, id) {
                    gl().bindTransformFeedback(target, id === 0 ? null : tables().transformFeedbacks[id]);
                }
                static glBeginTransformFeedback(primitiveMode) { gl().beginTransformFeedback(primitiveMode); }
                static glEndTransformFeedback() { gl().endTransformFeedback(); }
                static glPauseTransformFeedback() { gl().pauseTransformFeedback(); }
                static glResumeTransformFeedback() { gl().resumeTransformFeedback(); }
                static glTransformFeedbackVaryings(program, count, varyingsPtr, bufferMode) {
                    const p = tables().programs[program];
                    if (!p)
                        return;
                    const ptrs = readUInt32Array(varyingsPtr, count);
                    const names = [];
                    for (let i = 0; i < count; i++)
                        names.push(readCString(ptrs[i]));
                    gl().transformFeedbackVaryings(p, names, bufferMode);
                }
                static glGetTransformFeedbackVarying(program, index, bufSize, lengthPtr, sizePtr, typePtr, namePtr) {
                    const p = tables().programs[program];
                    if (!p)
                        return;
                    const info = gl().getTransformFeedbackVarying(p, index);
                    if (!info)
                        return;
                    writeInt32(sizePtr, info.size);
                    writeInt32(typePtr, info.type);
                    writeCString(namePtr, bufSize, info.name, lengthPtr);
                }
                // ------------------------------------------------------------------------------------
                // Misc: glGetAttachedShaders, glGetShaderPrecisionFormat, indexed queries, glGetStringi
                // ------------------------------------------------------------------------------------
                static glGetAttachedShaders(program, maxCount, countPtr, shadersPtr) {
                    var _a;
                    const p = tables().programs[program];
                    if (!p) {
                        if (countPtr)
                            writeInt32(countPtr, 0);
                        return;
                    }
                    const shaders = (_a = gl().getAttachedShaders(p)) !== null && _a !== void 0 ? _a : [];
                    const t = tables();
                    const n = Math.min(maxCount, shaders.length);
                    if (countPtr)
                        writeInt32(countPtr, n);
                    // Reverse-map WebGLShader objects to ids using the shaders table.
                    for (let i = 0; i < n; i++) {
                        let id = 0;
                        const sh = shaders[i];
                        if (sh && typeof sh.name === "number") {
                            id = sh.name;
                        }
                        else {
                            for (let j = 1; j < t.shaders.length; j++) {
                                if (t.shaders[j] === sh) {
                                    id = j;
                                    break;
                                }
                            }
                        }
                        writeUInt32(shadersPtr + i * 4, id);
                    }
                }
                static glGetShaderPrecisionFormat(shadertype, precisiontype, rangePtr, precisionPtr) {
                    const fmt = gl().getShaderPrecisionFormat(shadertype, precisiontype);
                    if (!fmt) {
                        writeInt32(rangePtr, 0);
                        writeInt32(rangePtr + 4, 0);
                        writeInt32(precisionPtr, 0);
                        return;
                    }
                    writeInt32(rangePtr, fmt.rangeMin | 0);
                    writeInt32(rangePtr + 4, fmt.rangeMax | 0);
                    writeInt32(precisionPtr, fmt.precision | 0);
                }
                static glGetIntegeri_v(target, index, dataPtr) {
                    const v = gl().getIndexedParameter(target, index);
                    writeInt32(dataPtr, typeof v === "number" ? (v | 0) : 0);
                }
                static glGetInteger64v(pname, dataPtr) {
                    const v = gl().getParameter(pname);
                    // 64-bit write: low and high 32-bit halves. JavaScript Numbers can represent up to 2^53.
                    const n = typeof v === "number" ? v : 0;
                    const HEAP32 = window.Module.HEAP32;
                    HEAP32[dataPtr >> 2] = n | 0;
                    HEAP32[(dataPtr >> 2) + 1] = Math.floor(n / 0x100000000) | 0;
                }
                static glGetInteger64i_v(target, index, dataPtr) {
                    const v = gl().getIndexedParameter(target, index);
                    const n = typeof v === "number" ? v : 0;
                    const HEAP32 = window.Module.HEAP32;
                    HEAP32[dataPtr >> 2] = n | 0;
                    HEAP32[(dataPtr >> 2) + 1] = Math.floor(n / 0x100000000) | 0;
                }
                static glGetBufferParameteri64v(target, pname, paramsPtr) {
                    const v = gl().getBufferParameter(target, pname);
                    const n = typeof v === "number" ? v : 0;
                    const HEAP32 = window.Module.HEAP32;
                    HEAP32[paramsPtr >> 2] = n | 0;
                    HEAP32[(paramsPtr >> 2) + 1] = Math.floor(n / 0x100000000) | 0;
                }
                static glGetStringi(name, index) {
                    var _a;
                    // WebGL2 exposes indexed strings only for GL_EXTENSIONS (via getSupportedExtensions).
                    const key = name * 0x10000 + index;
                    const cached = stringCache[key];
                    if (cached)
                        return cached;
                    let value = "";
                    if (name === 0x1F03 /* GL_EXTENSIONS */) {
                        const exts = (_a = gl().getSupportedExtensions()) !== null && _a !== void 0 ? _a : [];
                        if (index < exts.length)
                            value = exts[index];
                    }
                    const ptr = allocCString(value);
                    stringCache[key] = ptr;
                    return ptr;
                }
                // ------------------------------------------------------------------------------------
                // Large-arity shims (>8 args, routed through uno_gl_shim.c)
                // ------------------------------------------------------------------------------------
                static glTexSubImage2D(target, level, xoffset, yoffset, width, height, format, type, pixelsPtr) {
                    const ctx = gl();
                    if (unpackPboBound(ctx)) {
                        ctx.texSubImage2D(target, level, xoffset, yoffset, width, height, format, type, pixelsPtr);
                        return;
                    }
                    if (pixelsPtr === 0) {
                        ctx.texSubImage2D(target, level, xoffset, yoffset, width, height, format, type, null);
                        return;
                    }
                    const HEAPU8 = window.Module.HEAPU8;
                    const byteCount = width * height * 4;
                    ctx.texSubImage2D(target, level, xoffset, yoffset, width, height, format, type, HEAPU8.subarray(pixelsPtr, pixelsPtr + byteCount));
                }
                static glTexImage3D(target, level, internalformat, width, height, depth, border, format, type, pixelsPtr) {
                    const ctx = gl();
                    if (type === 0x1401 /* GL_UNSIGNED_BYTE */) {
                        if (internalformat === 0x1907 /* GL_RGB */)
                            internalformat = 0x8051 /* GL_RGB8 */;
                        else if (internalformat === 0x1908 /* GL_RGBA */)
                            internalformat = 0x8058 /* GL_RGBA8 */;
                    }
                    if (unpackPboBound(ctx)) {
                        ctx.texImage3D(target, level, internalformat, width, height, depth, border, format, type, pixelsPtr);
                    }
                    else if (pixelsPtr === 0) {
                        ctx.texImage3D(target, level, internalformat, width, height, depth, border, format, type, null);
                    }
                    else {
                        const HEAPU8 = window.Module.HEAPU8;
                        const byteCount = width * height * depth * 4;
                        ctx.texImage3D(target, level, internalformat, width, height, depth, border, format, type, HEAPU8.subarray(pixelsPtr, pixelsPtr + byteCount));
                    }
                }
                static glTexSubImage3D(target, level, xoffset, yoffset, zoffset, width, height, depth, format, type, pixelsPtr) {
                    const ctx = gl();
                    if (unpackPboBound(ctx)) {
                        ctx.texSubImage3D(target, level, xoffset, yoffset, zoffset, width, height, depth, format, type, pixelsPtr);
                        return;
                    }
                    if (pixelsPtr === 0) {
                        ctx.texSubImage3D(target, level, xoffset, yoffset, zoffset, width, height, depth, format, type, null);
                        return;
                    }
                    const HEAPU8 = window.Module.HEAPU8;
                    const byteCount = width * height * depth * 4;
                    ctx.texSubImage3D(target, level, xoffset, yoffset, zoffset, width, height, depth, format, type, HEAPU8.subarray(pixelsPtr, pixelsPtr + byteCount));
                }
                static glCopyTexSubImage3D(target, level, xoffset, yoffset, zoffset, x, y, width, height) {
                    gl().copyTexSubImage3D(target, level, xoffset, yoffset, zoffset, x, y, width, height);
                }
                static glCompressedTexImage3D(target, level, internalformat, width, height, depth, border, imageSize, dataPtr) {
                    const ctx = gl();
                    if (unpackPboBound(ctx)) {
                        ctx.compressedTexImage3D(target, level, internalformat, width, height, depth, border, imageSize, dataPtr);
                        return;
                    }
                    const HEAPU8 = window.Module.HEAPU8;
                    ctx.compressedTexImage3D(target, level, internalformat, width, height, depth, border, HEAPU8.subarray(dataPtr, dataPtr + imageSize));
                }
                static glCompressedTexSubImage2D(target, level, xoffset, yoffset, width, height, format, imageSize, dataPtr) {
                    const ctx = gl();
                    if (unpackPboBound(ctx)) {
                        ctx.compressedTexSubImage2D(target, level, xoffset, yoffset, width, height, format, imageSize, dataPtr);
                        return;
                    }
                    const HEAPU8 = window.Module.HEAPU8;
                    ctx.compressedTexSubImage2D(target, level, xoffset, yoffset, width, height, format, HEAPU8.subarray(dataPtr, dataPtr + imageSize));
                }
                static glCompressedTexSubImage3D(target, level, xoffset, yoffset, zoffset, width, height, depth, format, imageSize, dataPtr) {
                    const ctx = gl();
                    if (unpackPboBound(ctx)) {
                        ctx.compressedTexSubImage3D(target, level, xoffset, yoffset, zoffset, width, height, depth, format, imageSize, dataPtr);
                        return;
                    }
                    const HEAPU8 = window.Module.HEAPU8;
                    ctx.compressedTexSubImage3D(target, level, xoffset, yoffset, zoffset, width, height, depth, format, HEAPU8.subarray(dataPtr, dataPtr + imageSize));
                }
                static glBlitFramebuffer(srcX0, srcY0, srcX1, srcY1, dstX0, dstY0, dstX1, dstY1, mask, filter) {
                    gl().blitFramebuffer(srcX0, srcY0, srcX1, srcY1, dstX0, dstY0, dstX1, dstY1, mask, filter);
                }
            }
            // Desktop/ES capabilities WebGL2 has no toggle for. alwaysOn: the behavior is
            // unconditionally active in WebGL2 (enabling is a no-op, disabling is impossible);
            // otherwise the feature does not exist (enabling is impossible, disabling is a no-op).
            // Passing these to WebGL2's enable/disable would raise INVALID_ENUM on every call.
            WasmGLFunctions.fixedCaps = {
                0x809D: { name: "GL_MULTISAMPLE", alwaysOn: true },
                0x884F: { name: "GL_TEXTURE_CUBE_MAP_SEAMLESS", alwaysOn: true },
                0x8642: { name: "GL_PROGRAM_POINT_SIZE", alwaysOn: true },
                0x8D69: { name: "GL_PRIMITIVE_RESTART_FIXED_INDEX", alwaysOn: true },
                0x8F9D: { name: "GL_PRIMITIVE_RESTART", alwaysOn: true },
                0x8DB9: { name: "GL_FRAMEBUFFER_SRGB", alwaysOn: false },
                0x0B20: { name: "GL_LINE_SMOOTH", alwaysOn: false },
                0x0B41: { name: "GL_POLYGON_SMOOTH", alwaysOn: false },
                0x864F: { name: "GL_DEPTH_CLAMP", alwaysOn: false },
            };
            Runtime.WasmGLFunctions = WasmGLFunctions;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            class WebAssemblyThreading {
                static isThreadingEnabled() {
                    return globalThis.crossOriginIsolated &&
                        typeof SharedArrayBuffer !== "undefined" &&
                        Module.PThread !== undefined;
                }
                static getWindowObject() {
                    return globalThis.window;
                }
            }
            Runtime.WebAssemblyThreading = WebAssemblyThreading;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            class WebAssemblyWindowWrapper {
                constructor(owner) {
                    this.lastReportedOcclusion = -1;
                    this.isKeyboardOcclusionReportScheduled = false;
                    this.isKeyboardBlurPending = false;
                    this.owner = owner;
                }
                static getAssemblyExports() {
                    return WebAssemblyWindowWrapper.assemblyExports;
                }
                static async initialize(owner) {
                    const instance = new WebAssemblyWindowWrapper(owner);
                    await instance.build();
                    WebAssemblyWindowWrapper.activeInstances[owner] = instance;
                }
                static persistBootstrapperLoader() {
                    let bootstrapperLoaders = document.getElementsByClassName(WebAssemblyWindowWrapper.unoPersistentLoaderClassName);
                    if (bootstrapperLoaders.length > 0) {
                        let bootstrapperLoader = bootstrapperLoaders[0];
                        bootstrapperLoader.classList.add(WebAssemblyWindowWrapper.unoKeepLoaderClassName);
                    }
                }
                async build() {
                    WebAssemblyWindowWrapper.assemblyExports = await window.Module.getAssemblyExports("Uno.UI.Runtime.WebAssembly.Browser");
                    if (Runtime.WebAssemblyThreading.isThreadingEnabled()) {
                        this.onResize = WebAssemblyWindowWrapper.assemblyExports.Uno.UI.Runtime.WebAssemblyWindowWrapper.OnResizeAsync;
                        this.onViewportOcclusionChanged = WebAssemblyWindowWrapper.assemblyExports.Uno.UI.Runtime.WebAssemblyWindowWrapper.OnViewportOcclusionChangedAsync;
                        this.onWindowFocusChanged = WebAssemblyWindowWrapper.assemblyExports.Uno.UI.Runtime.WebAssemblyWindowWrapper.OnWindowFocusChangedAsync;
                        this.onDocumentVisibilityChanged = WebAssemblyWindowWrapper.assemblyExports.Uno.UI.Runtime.WebAssemblyWindowWrapper.OnDocumentVisibilityChangedAsync;
                    }
                    else {
                        this.onResize = WebAssemblyWindowWrapper.assemblyExports.Uno.UI.Runtime.WebAssemblyWindowWrapper.OnResize;
                        this.onViewportOcclusionChanged = WebAssemblyWindowWrapper.assemblyExports.Uno.UI.Runtime.WebAssemblyWindowWrapper.OnViewportOcclusionChanged;
                        this.onWindowFocusChanged = WebAssemblyWindowWrapper.assemblyExports.Uno.UI.Runtime.WebAssemblyWindowWrapper.OnWindowFocusChanged;
                        this.onDocumentVisibilityChanged = WebAssemblyWindowWrapper.assemblyExports.Uno.UI.Runtime.WebAssemblyWindowWrapper.OnDocumentVisibilityChanged;
                    }
                    this.containerElement = document.getElementById("uno-body");
                    if (!this.containerElement) {
                        // If not found, we simply create a new one.
                        this.containerElement = document.createElement("div");
                        this.containerElement.id = "uno-root";
                        document.body.appendChild(this.containerElement);
                    }
                    this.canvasElement = document.createElement("canvas");
                    this.canvasElement.id = Runtime.UnoDomIds.canvas;
                    this.canvasElement.setAttribute("aria-hidden", "true");
                    this.containerElement.appendChild(this.canvasElement);
                    await Runtime.Accessibility.setup();
                    window.addEventListener("resize", x => this.resize());
                    this.observeViewportSize();
                    window.addEventListener("contextmenu", x => {
                        x.preventDefault();
                    });
                    // The browser has no window activation; focus/blur and page visibility are the equivalents.
                    window.addEventListener("focus", () => this.onWindowFocus());
                    window.addEventListener("blur", () => this.onWindowBlur());
                    document.addEventListener("visibilitychange", () => this.onVisibilityChange());
                    // The on-screen keyboard shrinks the visual viewport without firing window "resize",
                    // so track it separately to report keyboard occlusion to the InputPane (issue 3).
                    if (window.visualViewport) {
                        window.visualViewport.addEventListener("resize", () => this.scheduleKeyboardOcclusionReport());
                        window.visualViewport.addEventListener("scroll", () => this.scheduleKeyboardOcclusionReport());
                    }
                    this.resize();
                }
                // Some mobile browsers (Chrome on iPad) can raise window "resize" before the layout
                // viewport has reflowed to the new orientation size, without raising a corrective
                // event afterward — leaving the Skia surface sized from a stale documentElement rect.
                // Observe the element resize() measures from and re-dispatch "resize" once it reports
                // its settled dimensions (ResizeObserver fires post-layout, so no polling is needed).
                observeViewportSize() {
                    if (typeof ResizeObserver === "undefined") {
                        console.debug("ResizeObserver is not available; the viewport settle correction is disabled.");
                        return;
                    }
                    const rootElement = document.documentElement;
                    const initialRect = rootElement.getBoundingClientRect();
                    this.lastObservedViewportSize = { width: initialRect.width, height: initialRect.height };
                    this.viewportResizeObserver = new ResizeObserver(() => {
                        const rect = rootElement.getBoundingClientRect();
                        const lastSize = this.lastObservedViewportSize;
                        if (lastSize && rect.width === lastSize.width && rect.height === lastSize.height) {
                            return;
                        }
                        this.lastObservedViewportSize = { width: rect.width, height: rect.height };
                        // Dispatch globally rather than calling this.resize(): other listeners size from
                        // this event too (BrowserRenderer sizes the canvas), and app code is owed the
                        // corrective resize the browser never fired.
                        window.dispatchEvent(new Event("resize"));
                    });
                    this.viewportResizeObserver.observe(rootElement);
                }
                // iOS WebKit blurs the window when the on-screen keyboard is dismissed and focuses it again on the next tap.
                // That isn't a deactivation: reporting it would light-dismiss the open popups.
                onWindowBlur() {
                    if (Runtime.BrowserInputHelper.isIOS && this.lastReportedOcclusion > 0) {
                        this.isKeyboardBlurPending = true;
                        return;
                    }
                    this.isKeyboardBlurPending = false;
                    this.onWindowFocusChanged(this.owner, false);
                }
                onWindowFocus() {
                    if (this.isKeyboardBlurPending) {
                        this.isKeyboardBlurPending = false;
                        return;
                    }
                    this.onWindowFocusChanged(this.owner, true);
                }
                onVisibilityChange() {
                    // Hiding the page after a keyboard blur does deactivate it.
                    if (document.hidden && this.isKeyboardBlurPending) {
                        this.isKeyboardBlurPending = false;
                        this.onWindowFocusChanged(this.owner, false);
                    }
                    this.onDocumentVisibilityChanged(this.owner, !document.hidden);
                }
                // The visual viewport fires "resize" and "scroll" together, and on every frame while the keyboard slides: report once per frame.
                scheduleKeyboardOcclusionReport() {
                    if (this.isKeyboardOcclusionReportScheduled) {
                        return;
                    }
                    this.isKeyboardOcclusionReportScheduled = true;
                    requestAnimationFrame(() => {
                        this.isKeyboardOcclusionReportScheduled = false;
                        this.reportKeyboardOcclusion();
                    });
                }
                // Reports how much of the viewport the on-screen keyboard occludes, in the same CSS pixels
                // as the window bounds. Gated on the invisible text input (#uno-input) being the active
                // element: the soft keyboard is only up during text entry, so viewport changes at any other
                // time (e.g. the mobile address bar collapsing) are deliberately reported as no occlusion.
                reportKeyboardOcclusion() {
                    var _a;
                    const viewport = window.visualViewport;
                    if (!viewport || !this.onViewportOcclusionChanged) {
                        return;
                    }
                    // Check focus before touching layout: visualViewport scroll/resize fires per frame during
                    // momentum scroll and keyboard animation, and getBoundingClientRect forces a reflow. When
                    // no text input is focused there is no keyboard, so skip the reflow entirely and report a
                    // single zero only if the last report was non-zero.
                    if (((_a = document.activeElement) === null || _a === void 0 ? void 0 : _a.id) !== Runtime.UnoDomIds.input) {
                        if (this.lastReportedOcclusion !== 0) {
                            this.lastReportedOcclusion = 0;
                            this.onViewportOcclusionChanged(this.owner, 0, 0, 0);
                        }
                        return;
                    }
                    const layout = document.documentElement.getBoundingClientRect();
                    const occludedHeight = Math.max(0, layout.height - viewport.height - viewport.offsetTop);
                    if (occludedHeight === this.lastReportedOcclusion) {
                        return;
                    }
                    this.lastReportedOcclusion = occludedHeight;
                    this.onViewportOcclusionChanged(this.owner, layout.width, layout.height, occludedHeight);
                }
                static removeLoading() {
                    var _a, _b, _c, _d;
                    const element = document.getElementById(WebAssemblyWindowWrapper.loadingElementId);
                    if (element) {
                        element.parentElement.removeChild(element);
                    }
                    let bootstrapperLoaders = document.getElementsByClassName(WebAssemblyWindowWrapper.unoPersistentLoaderClassName);
                    if (bootstrapperLoaders.length > 0) {
                        // Newer bootstrappers fade the loader out themselves; older ones don't expose dismissLoader.
                        const dismissLoader = (_d = (_c = (_b = (_a = globalThis.Uno) === null || _a === void 0 ? void 0 : _a.WebAssembly) === null || _b === void 0 ? void 0 : _b.Bootstrap) === null || _c === void 0 ? void 0 : _c.Bootstrapper) === null || _d === void 0 ? void 0 : _d.dismissLoader;
                        if (typeof dismissLoader === "function") {
                            dismissLoader();
                        }
                        else {
                            let bootstrapperLoader = bootstrapperLoaders[0];
                            bootstrapperLoader.parentElement.removeChild(bootstrapperLoader);
                        }
                    }
                }
                static getInstance(owner) {
                    const instance = this.activeInstances[owner];
                    if (!instance) {
                        throw `WebAssemblyWindowWrapper for instance ${owner} not found.`;
                    }
                    return instance;
                }
                static getContainerId(owner) {
                    return WebAssemblyWindowWrapper.getInstance(owner).containerElement.id;
                }
                static getCanvasId(owner) {
                    return WebAssemblyWindowWrapper.getInstance(owner).canvasElement.id;
                }
                static getSearchParams() {
                    if (typeof URLSearchParams === "function") {
                        return new URLSearchParams(window.location.search).toString();
                    }
                    else {
                        const queryIndex = document.location.search.indexOf("?");
                        if (queryIndex !== -1) {
                            return document.location.search.substring(queryIndex + 1);
                        }
                        return "";
                    }
                }
                resize() {
                    // Measures the same element observeViewportSize() watches — keep the two in sync.
                    var rect = document.documentElement.getBoundingClientRect();
                    this.lastObservedViewportSize = { width: rect.width, height: rect.height };
                    this.onResize(this.owner, rect.width, rect.height, globalThis.devicePixelRatio);
                }
                static setCursor(cssCursor) {
                    document.body.style.cursor = cssCursor;
                }
                resizeWindow(width, height) {
                    window.resizeTo(width, height);
                }
                moveWindow(x, y) {
                    window.moveTo(x, y);
                }
            }
            WebAssemblyWindowWrapper.unoPersistentLoaderClassName = "uno-persistent-loader";
            WebAssemblyWindowWrapper.loadingElementId = "uno-loading";
            WebAssemblyWindowWrapper.unoKeepLoaderClassName = "uno-keep-loader";
            WebAssemblyWindowWrapper.activeInstances = {};
            Runtime.WebAssemblyWindowWrapper = WebAssemblyWindowWrapper;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Uno;
(function (Uno) {
    var UI;
    (function (UI) {
        var Runtime;
        (function (Runtime) {
            class WebGlBrowserRenderer {
                constructor(canvas) {
                    this.canvas = canvas;
                    this.anyGL = Runtime.EmscriptenWebGL.assertGL();
                    this.glCtx = Runtime.EmscriptenWebGL.createContext(this.canvas, { antialias: 1 });
                    if (!this.glCtx || this.glCtx < 0)
                        throw `Failed to create WebGL context: err ${this.glCtx}`;
                }
                static tryCreateInstance(canvasId) {
                    try {
                        if (!canvasId)
                            throw 'No <canvas> element or ID was provided';
                        const canvas = document.getElementById(canvasId);
                        if (!canvas)
                            throw `No <canvas> with id ${canvasId} was found`;
                        const instance = new WebGlBrowserRenderer(canvas);
                        WebGlBrowserRenderer.makeCurrent(instance);
                        // Starting from .NET 7 the GLctx is defined in an inaccessible scope
                        // when the current GL context changes. We need to pick it up from the
                        // GL.currentContext instead.
                        let currentGLctx = instance.anyGL.currentContext && instance.anyGL.currentContext.GLctx;
                        if (!currentGLctx)
                            throw `Failed to get current WebGL context`;
                        return {
                            success: true,
                            instance: instance,
                            glCtxHandle: instance.glCtx,
                            fbo: currentGLctx.getParameter(currentGLctx.FRAMEBUFFER_BINDING),
                            stencil: currentGLctx.getParameter(currentGLctx.STENCIL_BITS),
                            sample: 0,
                            depth: currentGLctx.getParameter(currentGLctx.DEPTH_BITS),
                        };
                    }
                    catch (e) {
                        return {
                            success: false,
                            error: e.toString()
                        };
                    }
                }
                static makeCurrent(instance) {
                    instance.anyGL.makeContextCurrent(instance.glCtx);
                }
            }
            Runtime.WebGlBrowserRenderer = WebGlBrowserRenderer;
        })(Runtime = UI.Runtime || (UI.Runtime = {}));
    })(UI = Uno.UI || (Uno.UI = {}));
})(Uno || (Uno = {}));
var Microsoft;
(function (Microsoft) {
    var UI;
    (function (UI) {
        var Xaml;
        (function (Xaml) {
            var Controls;
            (function (Controls) {
                class WebView {
                    static buildImports(assembly) {
                        if (!WebView.unoExports) {
                            window.Module.getAssemblyExports(assembly)
                                .then((e) => {
                                WebView.unoExports = e.Microsoft.UI.Xaml.Controls.NativeWebView;
                            });
                        }
                    }
                    static reload(htmlId) {
                        document.getElementById(htmlId).contentWindow.location.reload();
                    }
                    static stop(htmlId) {
                        document.getElementById(htmlId).contentWindow.stop();
                    }
                    static goBack(htmlId) {
                        document.getElementById(htmlId).contentWindow.history.back();
                    }
                    static goForward(htmlId) {
                        document.getElementById(htmlId).contentWindow.history.forward();
                    }
                    static executeScript(htmlId, script) {
                        return document.getElementById(htmlId).contentWindow.eval(script);
                    }
                    static getDocumentTitle(htmlId) {
                        var _a, _b;
                        // A cross-origin document has no contentDocument.
                        return (_b = (_a = document.getElementById(htmlId).contentDocument) === null || _a === void 0 ? void 0 : _a.title) !== null && _b !== void 0 ? _b : "";
                    }
                    static setAttribute(htmlId, name, value) {
                        document.getElementById(htmlId).setAttribute(name, value);
                    }
                    static getAttribute(htmlId, name) {
                        return document.getElementById(htmlId).getAttribute(name);
                    }
                    static navigate(htmlId, url) {
                        const iframe = document.getElementById(htmlId);
                        if (iframe) {
                            WebView.lastKnownUrls.set(iframe, WebView.toAbsoluteUrl(url));
                            try {
                                if (iframe.contentWindow) {
                                    iframe.contentWindow.location.href = url;
                                }
                            }
                            catch (_a) {
                                // Fall back to setAttribute if contentWindow access fails (cross-origin)
                                iframe.setAttribute("src", url);
                            }
                        }
                    }
                    static navigateToString(htmlId, html) {
                        const iframe = document.getElementById(htmlId);
                        if (iframe) {
                            // The URL of a srcdoc document, which the browser hides in a sandboxed frame. It's recorded before srcdoc is set,
                            // so a load that follows right away finds it.
                            WebView.lastKnownUrls.set(iframe, "about:srcdoc");
                            iframe.setAttribute("srcdoc", html);
                        }
                    }
                    // The URL of the frame's document or, when the browser hides it, the last URL known for the frame. Reading it doesn't
                    // change that last URL, so a navigation that hasn't loaded yet keeps the URL it recorded.
                    static getCurrentUrl(htmlId) {
                        const iframe = document.getElementById(htmlId);
                        return (iframe === null || iframe === void 0 ? void 0 : iframe.contentWindow) ? WebView.readUrl(iframe).url : null;
                    }
                    static readUrl(iframe) {
                        var _a, _b;
                        try {
                            return { url: iframe.contentWindow.location.href, isCrossOrigin: false };
                        }
                        catch (e) {
                            if (((_a = e) === null || _a === void 0 ? void 0 : _a.name) !== "SecurityError") {
                                throw e;
                            }
                            // The browser hides the location of a cross-origin document (another site, a data: URL, a sandboxed page).
                            return { url: (_b = WebView.lastKnownUrls.get(iframe)) !== null && _b !== void 0 ? _b : null, isCrossOrigin: true };
                        }
                    }
                    // Resolves a URL as navigating the frame does, since a virtual host mapping navigates to a path relative to the app.
                    static toAbsoluteUrl(url) {
                        try {
                            return new URL(url, document.baseURI).href;
                        }
                        catch (_a) {
                            // The browser can't navigate to it either.
                            return url;
                        }
                    }
                    static initializeStyling(htmlId) {
                        const iframe = document.getElementById(htmlId);
                        iframe.style.backgroundColor = "transparent";
                        iframe.style.border = "0";
                    }
                    static enableCredentialless(htmlId) {
                        if (!("credentialless" in HTMLIFrameElement.prototype)) {
                            console.warn("Credentialless iframes are not supported by this browser, cross-origin WebView2 content may be blocked.");
                        }
                        document.getElementById(htmlId).setAttribute("credentialless", "");
                    }
                    static getPackageBase() {
                        if (WebView.cachedPackageBase !== null) {
                            return WebView.cachedPackageBase;
                        }
                        const pathsToCheck = [
                            ...Array.from(document.getElementsByTagName('script')).map(s => s.src),
                        ];
                        for (const path of pathsToCheck) {
                            const m = path === null || path === void 0 ? void 0 : path.match(/\/package_[^\/]+/);
                            if (m) {
                                const packageBase = "./" + m[0].substring(1);
                                WebView.cachedPackageBase = packageBase;
                                return packageBase;
                            }
                        }
                        WebView.cachedPackageBase = ".";
                        return ".";
                    }
                    static setupEvents(htmlId) {
                        const iframe = document.getElementById(htmlId);
                        iframe.addEventListener('load', WebView.onLoad);
                    }
                    static cleanupEvents(htmlId) {
                        const iframe = document.getElementById(htmlId);
                        iframe.removeEventListener('load', WebView.onLoad);
                    }
                    static onLoad(event) {
                        const iframe = event.currentTarget;
                        const { url, isCrossOrigin } = WebView.readUrl(iframe);
                        if (!isCrossOrigin && url !== null) {
                            WebView.lastKnownUrls.set(iframe, url);
                        }
                        const isMultithreaded = globalThis.Uno.UI.Runtime.WebAssemblyThreading.isThreadingEnabled();
                        if (isMultithreaded) {
                            WebView.unoExports.DispatchLoadEventAsync(iframe.id, url)
                                .catch(() => console.warn("[WebView] Couldn't dispatch the load event"));
                        }
                        else {
                            WebView.unoExports.DispatchLoadEvent(iframe.id, url);
                        }
                        if (isCrossOrigin) {
                            // Such a document can't be hooked for NewWindowRequested either.
                            return;
                        }
                        try {
                            if (iframe.contentWindow) {
                                const unoExports = WebView.unoExports;
                                if (!iframe.contentWindow.__unoOpenOverridden) {
                                    if (!iframe.contentWindow.__unoOriginalOpen) {
                                        iframe.contentWindow.__unoOriginalOpen = iframe.contentWindow.open;
                                    }
                                    iframe.contentWindow.open = function (url, target, features) {
                                        const referer = iframe.contentWindow.location.href;
                                        if (isMultithreaded) {
                                            unoExports.DispatchNewWindowRequestedAsync(iframe.id, url || '', referer)
                                                .then((handled) => {
                                                if (!handled) {
                                                    iframe.contentWindow.__unoOriginalOpen.call(this, url, target, features);
                                                }
                                            })
                                                .catch(() => console.warn("[WebView] Couldn't dispatch NewWindowRequested"));
                                        }
                                        else {
                                            const handled = unoExports.DispatchNewWindowRequested(iframe.id, url || '', referer);
                                            if (!handled) {
                                                return iframe.contentWindow.__unoOriginalOpen.call(this, url, target, features);
                                            }
                                        }
                                        // In MT, we always return null since we cannot know whether DispatchNewWindowRequested
                                        // was handled or not before this call returns.
                                        return null;
                                    };
                                    iframe.contentWindow.__unoOpenOverridden = true;
                                }
                                iframe.contentDocument.addEventListener('click', (e) => {
                                    const target = e.target;
                                    const link = target.closest('a[target="_blank"]');
                                    if (link) {
                                        const targetUrl = link.href;
                                        const referer = iframe.contentWindow.location.href;
                                        if (isMultithreaded) {
                                            // In MT, we always preventDefault()/stopPropagation(), if the click wasn't handled we play it back.
                                            e.preventDefault();
                                            e.stopPropagation();
                                            unoExports.DispatchNewWindowRequestedAsync(iframe.id, targetUrl, referer)
                                                .then((handled) => {
                                                if (!handled) {
                                                    iframe.contentWindow.__unoOriginalOpen.call(iframe.contentWindow, targetUrl, '_blank');
                                                }
                                            })
                                                .catch(() => console.warn("[WebView] Couldn't dispatch NewWindowRequested"));
                                            return;
                                        }
                                        const handled = unoExports.DispatchNewWindowRequested(iframe.id, targetUrl, referer);
                                        if (handled) {
                                            e.preventDefault();
                                            e.stopPropagation();
                                        }
                                    }
                                });
                            }
                        }
                        catch (e) {
                            // Cross-origin documents were skipped above, so a failure here is unexpected.
                            console.warn("Uno.WebView: Could not attach NewWindowRequested handlers.", e);
                        }
                    }
                }
                WebView.cachedPackageBase = null;
                // The last URL known for each frame, because the location of a cross-origin document can't be read.
                WebView.lastKnownUrls = new WeakMap();
                Controls.WebView = WebView;
            })(Controls = Xaml.Controls || (Xaml.Controls = {}));
        })(Xaml = UI.Xaml || (UI.Xaml = {}));
    })(UI = Microsoft.UI || (Microsoft.UI = {}));
})(Microsoft || (Microsoft = {}));
