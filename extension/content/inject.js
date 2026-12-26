// Keep in sync with the page-world bridge guard. These checks run before any
// startup hooks because verification frames inspect native DOM/history APIs.
function isChallengeUrl(value) {
  try {
    var url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    var hostname = url.hostname.toLowerCase().replace(/\.$/, "");
    return (
      hostname === "challenges.cloudflare.com" ||
      hostname.endsWith(".challenges.cloudflare.com") ||
      url.pathname === "/cdn-cgi/challenge-platform" ||
      url.pathname.indexOf("/cdn-cgi/challenge-platform/") === 0
    );
  } catch (_error) {
    return false;
  }
}

function isChallengeDocument(win) {
  try {
    if (isChallengeUrl(win.location.href)) return true;
    if (!/^about:(blank|srcdoc)(?:[?#]|$)/i.test(win.location.href)) {
      return false;
    }
    // match_about_blank can inherit a challenge document's eligibility.
    if (
      isChallengeUrl(win.document.baseURI) ||
      isChallengeUrl(win.document.referrer)
    ) {
      return true;
    }
    return win.parent !== win && isChallengeDocument(win.parent);
  } catch (_error) {
    // A cross-origin ancestor is inaccessible; use only the URLs we can read.
    return false;
  }
}

function hasChallengeResource(node) {
  if (!node) return false;
  if (
    (node.nodeName === "SCRIPT" || node.nodeName === "IFRAME") &&
    isChallengeUrl(node.src)
  ) {
    return true;
  }
  if (!node.firstElementChild || typeof node.querySelectorAll !== "function") {
    return false;
  }
  var resources = node.querySelectorAll("script[src], iframe[src]");
  for (var i = 0; i < resources.length; i++) {
    if (isChallengeUrl(resources[i].src)) return true;
  }
  return false;
}

var vscIsChallengeDocument = isChallengeDocument(window);
var vscPageHooksSuspended = false;
var vscPageHooksInactive = false;
var vscPageHooksStateScheduled = false;
var vscPageHooksDesiredActive = true;
var vscChallengeObserver = null;
var vscDetachedShadowRecentUntil = 0;
var vscLastActionShadowRescanAt = null;
// Set while root observers are parked for an inactive page; the next active
// reconcile must then rediscover everything inserted in the meantime.
var vscMediaDiscoveryDeactivated = false;

function suspendPageHooks(reason) {
  if (vscPageHooksSuspended) return;
  if (reason === "inactive") {
    if (vscPageHooksInactive) return;
    vscPageHooksInactive = true;
  } else {
    vscPageHooksSuspended = true;
  }
  document.dispatchEvent(new Event("speeder-restore-page-hooks"));
  window.vscPageShadowBridgeRequested = false;
  window.vscPageShadowBridgeLoaded = false;
  window.vscPageNavigationApiBridgeLoaded = false;
  clearTimeout(window.vscPageShadowBridgeRetryTimer);
  var bridge = window.vscPageShadowBridgeScript;
  if (bridge) bridge.remove();
  if (vscPageHooksSuspended && vscChallengeObserver) vscChallengeObserver.disconnect();
  if (Array.isArray(window.vscBoundedShadowFallbackTimers)) {
    window.vscBoundedShadowFallbackTimers.forEach(function(timer) {
      clearTimeout(timer);
    });
    window.vscBoundedShadowFallbackTimers.length = 0;
  }
  // The location watch is what lets a later enabled route reactivate us. The
  // bounded shadow fallback only matters while Speeder may control media;
  // reactivation runs its own full discovery.
  startLocationWatchFallback();
  if (!vscPageHooksInactive) startBoundedShadowFallback();
}

// Use the same site-activity decision as controllers, excluding the temporary
// tab pause. Coalesce hydration/navigation/storage bursts before touching hooks.
function schedulePageHooksState(active) {
  vscPageHooksDesiredActive = active;
  if (vscPageHooksStateScheduled || vscPageHooksSuspended) return;
  vscPageHooksStateScheduled = true;
  Promise.resolve().then(function() {
    vscPageHooksStateScheduled = false;
    if (vscPageHooksSuspended) return;
    if (!vscPageHooksDesiredActive) {
      suspendPageHooks("inactive");
    } else if (vscPageHooksInactive) {
      vscPageHooksInactive = false;
      window.vscPageShadowBridgeRetries = 0;
      installPageShadowBridge();
      rescanOpenShadowRoots(document);
    }
  });
}

function detectChallengeResources(mutations) {
  if (vscPageHooksSuspended) return;
  for (var i = 0; i < mutations.length; i++) {
    var mutation = mutations[i];
    if (mutation.type === "attributes") {
      var target = mutation.target;
      // Attribute churn on images and other elements must stay constant-time.
      if (mutation.attributeName === "src" &&
          (target.nodeName === "SCRIPT" || target.nodeName === "IFRAME") &&
          isChallengeUrl(target.src)) suspendPageHooks();
    }
    for (var j = 0; j < mutation.addedNodes.length; j++) {
      var node = mutation.addedNodes[j];
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (hasChallengeResource(node)) suspendPageHooks();
    }
    if (vscPageHooksSuspended) return;
  }
}

function watchChallengeResources() {
  if (hasChallengeResource(document)) {
    suspendPageHooks();
    return;
  }
  // Parser script end tags flush mutation microtasks; inserted external scripts
  // normally still fetch then. Restore hooks here, before idle media discovery.
  vscChallengeObserver = new MutationObserver(detectChallengeResources);
  vscChallengeObserver.observe(document, {
    attributes: true,
    attributeFilter: ["src"],
    childList: true,
    subtree: true
  });
}

var lastToggleSpeed = {}; // Store last toggle speeds per video
var speederShared =
  typeof SpeederShared === "object" && SpeederShared ? SpeederShared : {};
var controllerUtils = speederShared.controllerUtils || {};
var keyBindingUtils = speederShared.keyBindings || {};
var frameStepper = speederShared.frameStepper || null;
var siteRuleUtils = speederShared.siteRules || {};
var sharedSettingsDefaults =
  typeof vscGetSettingsDefaults === "function"
    ? vscGetSettingsDefaults()
    : null;

function getSharedDefault(key, fallback) {
  if (
    sharedSettingsDefaults &&
    Object.prototype.hasOwnProperty.call(sharedSettingsDefaults, key)
  ) {
    var value = sharedSettingsDefaults[key];
    if (Array.isArray(value)) {
      return value.map(function(item) {
        return item && typeof item === "object"
          ? Object.assign({}, item)
          : item;
      });
    }
    return value;
  }
  return fallback;
}

function getViewportScrollEpoch(win) {
  return Number(win && win.vscViewportScrollEpoch) || 0;
}

function getViewportScrollX(win) {
  var scrollX = Number(win && win.scrollX);
  if (Number.isFinite(scrollX)) return scrollX;
  return Number(win && win.pageXOffset) || 0;
}

function getViewportScrollY(win) {
  var scrollY = Number(win && win.scrollY);
  if (Number.isFinite(scrollY)) return scrollY;
  return Number(win && win.pageYOffset) || 0;
}

function cacheVideoRect(wrapper, video, rect) {
  if (!wrapper || !rect) return null;
  var win =
    video && video.ownerDocument ? video.ownerDocument.defaultView : window;
  wrapper.vscVideoRect = {
    left: Number(rect.left) || 0,
    top: Number(rect.top) || 0,
    right: Number(rect.right) || 0,
    bottom: Number(rect.bottom) || 0,
    width: Number(rect.width) || 0,
    height: Number(rect.height) || 0,
    viewportScrollEpoch: getViewportScrollEpoch(win),
    viewportScrollX: getViewportScrollX(win),
    viewportScrollY: getViewportScrollY(win)
  };
  return wrapper.vscVideoRect;
}

function getCachedVideoRect(video) {
  var wrapper = video && video.vsc && video.vsc.div;
  var rect = (wrapper && wrapper.vscVideoRect) || null;
  if (!rect || !video) return rect;

  var win = video.ownerDocument && video.ownerDocument.defaultView;
  var currentScrollEpoch = getViewportScrollEpoch(win);
  if (
    rect.viewportScrollEpoch === currentScrollEpoch &&
    rect.viewportScrollX === getViewportScrollX(win) &&
    rect.viewportScrollY === getViewportScrollY(win)
  ) {
    return rect;
  }

  // Scrolling changes getBoundingClientRect() without changing player layout.
  // Refresh lazily on the next action so targeting stays exact for normal,
  // fixed, sticky, and nested-scroll players without layout work per scroll.
  try {
    return cacheVideoRect(wrapper, video, video.getBoundingClientRect());
  } catch (_error) {
    return rect;
  }
}

function getPrimaryVideoElement(mediaElements) {
  var candidates = Array.isArray(mediaElements)
    ? mediaElements
    : tc.mediaElements;
  if (!candidates || candidates.length === 0) return null;

  var best = null;
  var bestScore = -Infinity;
  candidates.forEach(function(el, index) {
    if (!el || !el.vsc || !el.isConnected) return;

    var rect = getCachedVideoRect(el);
    var hasCachedRect = Boolean(rect);
    if (!rect) {
      try {
        rect = el.getBoundingClientRect();
      } catch (_error) {}
    }

    var width = rect && Number(rect.width) > 0 ? Number(rect.width) : 0;
    var height = rect && Number(rect.height) > 0 ? Number(rect.height) : 0;
    var win = el.ownerDocument && el.ownerDocument.defaultView;
    var viewportWidth = (win && win.innerWidth) || width;
    var viewportHeight = (win && win.innerHeight) || height;
    var visibleWidth = rect
      ? Math.max(0, Math.min(rect.right, viewportWidth) - Math.max(rect.left, 0))
      : 0;
    var visibleHeight = rect
      ? Math.max(0, Math.min(rect.bottom, viewportHeight) - Math.max(rect.top, 0))
      : 0;
    var visibleArea = visibleWidth * visibleHeight;
    var visuallyAvailable = visibleArea > 0;
    if (
      el.vsc.div &&
      el.vsc.div.classList.contains("vsc-geometry-hidden")
    ) {
      visuallyAvailable = false;
    } else if (!hasCachedRect) {
      try {
        var computed = win && win.getComputedStyle(el);
        if (
          computed &&
          (computed.display === "none" ||
            computed.visibility === "hidden" ||
            Number(computed.opacity) === 0)
        ) {
          visuallyAvailable = false;
        }
      } catch (_error) {}
    }

    var score = visibleArea;
    if (visuallyAvailable) score += 1e12;
    if (!el.paused && !el.ended) {
      score += visuallyAvailable ? 1e11 : 1e6;
    }
    if (el.vsc.lastActivityAt) {
      score += Math.max(0, 1e9 - (Date.now() - el.vsc.lastActivityAt));
    }
    if (el.ended) score -= 1e11;
    // Stable tie-break: prefer the most recently registered media element.
    score += index / 1000;

    if (score > bestScore) {
      best = el;
      bestScore = score;
    }
  });

  return best;
}

function getDiagnosticsSnapshot(media) {
  var primary = media || getPrimaryVideoElement();
  if (!primary) return null;

  var fullscreenElement = getFullscreenElement(primary.ownerDocument);
  var rect = null;
  try {
    rect = primary.getBoundingClientRect();
  } catch (_error) {}

  return {
    pageHooks: {
      installed: window.vscPageShadowBridgeLoaded === true,
      suspended: vscPageHooksSuspended || vscPageHooksInactive,
      reason: vscPageHooksSuspended ? "challenge" : vscPageHooksInactive ? "inactive" : null
    },
    controllers: tc.mediaElements.filter(function(item) {
      return item && item.vsc && item.isConnected;
    }).map(function(item) {
      return getControllerMountDiagnostics(item, getFullscreenElement(item.ownerDocument));
    }),
    mediaCount: tc.mediaElements.filter(function(item) {
      return item && item.isConnected;
    }).length,
    mediaType: String(primary.nodeName || "media").toLowerCase(),
    playbackRate: Number(primary.playbackRate),
    paused: primary.paused === true,
    ended: primary.ended === true,
    readyState: Number(primary.readyState) || 0,
    muted: primary.muted === true,
    volume: Number(primary.volume),
    dimensions: rect
      ? [Math.round(Number(rect.width) || 0), Math.round(Number(rect.height) || 0)]
      : [0, 0],
    fullscreen: {
      active: Boolean(fullscreenElement),
      element: fullscreenElement
        ? String(fullscreenElement.nodeName || "element").toLowerCase()
        : null,
      ownsMedia: Boolean(
        fullscreenElement &&
          (fullscreenElement === primary ||
            isComposedDescendant(primary, fullscreenElement))
      )
    },
    controller: getControllerMountDiagnostics(primary, fullscreenElement),
    effectiveSettings: {
      enabled: tc.settings.enabled !== false,
      tabPaused: tc.tabPaused === true,
      startHidden: tc.settings.startHidden === true,
      hideWithControls: tc.settings.hideWithControls === true,
      rememberSpeed: tc.settings.rememberSpeed === true,
      forceLastSavedSpeed: tc.settings.forceLastSavedSpeed === true,
      shortcutTargetMode: tc.settings.shortcutTargetMode
    },
    siteRule: {
      matched: Boolean(tc.activeSiteRule),
      disabled: Boolean(
        tc.activeSiteRule &&
          siteRuleUtils.isSiteRuleDisabled(tc.activeSiteRule)
      ),
      overrideKeys: tc.activeSiteRule
        ? Object.keys(tc.activeSiteRule)
            .filter(function(key) {
              return key !== "pattern" && key !== "title";
            })
            .sort()
        : []
    }
  };
}

function getControllerMountDiagnostics(media, fullscreenElement) {
  var controller = media.vsc;
  var wrapper = controller && controller.div;
  return {
    present: Boolean(wrapper),
    connected: Boolean(wrapper && wrapper.isConnected),
    fullscreenActive: Boolean(fullscreenElement),
    insideFullscreen: Boolean(wrapper && fullscreenElement &&
      isComposedDescendant(wrapper, fullscreenElement)),
    normalMount: Boolean(wrapper && controller &&
      wrapper.parentNode === controller.normalControllerMount),
    popoverOpen: isControllerPopoverOpen(wrapper),
    hidden: Boolean(wrapper && wrapper.classList.contains("vsc-hidden")),
    geometryHidden: Boolean(wrapper && wrapper.classList.contains("vsc-geometry-hidden")),
    autohide: Boolean(wrapper && wrapper.classList.contains("ytp-autohide")),
    idleHidden: Boolean(wrapper && wrapper.classList.contains("vsc-idle-hidden")),
    fullscreenPopover: Boolean(wrapper && wrapper.classList.contains("vsc-fullscreen-popover")),
    location: controller ? controller.controllerLocation : null
  };
}

var tc = {
  settings: {
    lastSpeed: getSharedDefault("lastSpeed", 1.0),
    enabled: getSharedDefault("enabled", true),
    speeds: {},
    rememberSpeed: getSharedDefault("rememberSpeed", false),
    forceLastSavedSpeed: getSharedDefault("forceLastSavedSpeed", false),
    audioBoolean: getSharedDefault("audioBoolean", false),
    showAmbientLoopControls: getSharedDefault(
      "showAmbientLoopControls",
      false
    ),
    startHidden: getSharedDefault("startHidden", false),
    hideWithControls: getSharedDefault("hideWithControls", false),
    hideWithControlsTimer: getSharedDefault("hideWithControlsTimer", 2.0),
    controllerLocation: getSharedDefault("controllerLocation", "top-left"),
    controllerOpacity: getSharedDefault("controllerOpacity", 0.3),
    controllerMarginTop: getSharedDefault("controllerMarginTop", 0),
    controllerMarginRight: getSharedDefault("controllerMarginRight", 0),
    controllerMarginBottom: getSharedDefault("controllerMarginBottom", 65),
    controllerMarginLeft: getSharedDefault("controllerMarginLeft", 0),
    shortcutTargetMode: getSharedDefault("shortcutTargetMode", "closest"),
    keyBindings: getSharedDefault("keyBindings", []),
    siteRules: getSharedDefault("siteRules", []),
    controllerButtons: getSharedDefault("controllerButtons", []),
    popupControllerButtons: getSharedDefault("popupControllerButtons", []),
    popupMatchHoverControls: getSharedDefault("popupMatchHoverControls", true),
    showPopupControlBar: getSharedDefault("showPopupControlBar", true),
    defaultLogLevel: 3,
    logLevel: 3,
    enableSubtitleNudge: getSharedDefault("enableSubtitleNudge", false),
    subtitleNudgeEnabledByDefault: getSharedDefault(
      "subtitleNudgeEnabledByDefault",
      true
    ),
    subtitleNudgeInterval: getSharedDefault("subtitleNudgeInterval", 250),
    subtitleNudgeAmount: getSharedDefault("subtitleNudgeAmount", 0.001),
    customButtonIcons: {}
  },
  mediaElements: [],
  pendingLastSpeedSave: null,
  pendingLastSpeedValue: null,
  lastSpeedSaveRetries: 0,
  lastSpeedWriteInFlight: false,
  lastSpeedWriteValue: null,
  pendingRememberedSpeedsSave: null,
  rememberedSpeedsSaveRetries: 0,
  rememberedSpeedsWriteEpoch: 0,
  rememberedSpeedsWriteInFlight: null,
  rememberedSpeedsResetAt: 0,
  speedAccessTimes: {},
  persistedLastSpeed: 1.0,
  activeSiteRule: null,
  tabPaused: false,
  siteRuleBase: null,
  siteRuleAppliedHref: null,
  runtimeSettingsHydrated: false,
  rawSyncSettingsSnapshot: null,
  pendingMediaCandidates: [],
  pendingMediaCandidateNodes: new WeakSet(),
  settingsReloadRetries: 0,
  lastPointerPosition: null,
  lastInteractedMedia: null,
  frameToken:
    window.crypto && typeof window.crypto.randomUUID === "function"
      ? window.crypto.randomUUID()
      : String(Date.now()) + "-" + Math.random().toString(36).slice(2)
};

function isSpeederActiveForCurrentPage() {
  var active = siteRuleUtils.isSpeederActiveForSite(
    tc.settings.enabled,
    tc.activeSiteRule
  );
  if (tc.runtimeSettingsHydrated) schedulePageHooksState(active);
  return tc.tabPaused !== true && active;
}

// After hydration, a disabled site, disabled global setting or paused tab
// means Speeder leaves the page alone: no root observers, scans or fallback
// walks. Reactivation always goes through a full discovery pass.
function isDiscoveryInactive() {
  return tc.runtimeSettingsHydrated === true && !isSpeederActiveForCurrentPage();
}

function deactivateMediaDiscovery(doc) {
  clearDeferredMediaCandidates();
  tc.pendingMediaCandidates.length = 0;
  tc.pendingMediaCandidateNodes = new WeakSet();
  tc.mediaElements.slice().forEach(function(media) {
    removeController(media);
  });
  // Park every observed root; resumeSuspendedObservedRoots() reattaches and
  // rescans shadow roots, and the flag forces a document scan on reactivation.
  vscMediaDiscoveryDeactivated = true;
  if (doc) suspendRootMutationObserver(doc, false);
  forEachTrackedObservedRoot(function(root) {
    suspendRootMutationObserver(root, true);
    return true;
  });
}

function applyTabPausedState(paused) {
  tc.tabPaused = paused === true;
  if (!tc.runtimeSettingsHydrated) return;
  if (tc.tabPaused) {
    clearAllSpeedRestoreEnforcement();
    deactivateMediaDiscovery(document);
    return;
  }
  initializeWhenReady(document, true);
}

var MIN_SPEED = Number(keyBindingUtils.MIN_SPEED) || 0.1;
var MAX_SPEED = Number(keyBindingUtils.MAX_SPEED) || 16;
var YT_NATIVE_MIN = 0.25;
var YT_NATIVE_MAX = 2.0;
var YT_NATIVE_STEP = 0.05;
var vscAuthorShadowHostNames = new Set([
  "article", "aside", "blockquote", "body", "div", "footer", "h1", "h2",
  "h3", "h4", "h5", "h6", "header", "main", "nav", "p", "section", "span"
]);
var vscObservedRoots = new WeakSet();
var vscShadowBridgeListenerRoots = new WeakSet();
var vscObservedRootList = [];
var vscSupportsWeakRootReferences = typeof WeakRef === "function";
var vscSuspendedObservedRoots = new WeakSet();
var vscSuspendedObservedRootList = [];
var vscConnectedScannedRoots = new WeakSet();
var vscInitializedDocuments = new WeakSet();
var vscSourceObjectIds = new WeakMap();
var vscNextSourceObjectId = 1;
var vscControllersByMount = new WeakMap();
var vscDeferredMediaCandidates = new Set();
// Per-video hasInteractivePlayerChrome verdicts. The check forces layout on the
// video and up to four ancestors, and each media load fires ~6 lifecycle
// events. Entries are dropped on source/parent/size change and the whole map is
// replaced on navigation and settings changes (removeIneligibleMediaControllers).
var vscPlayerChromeVerdicts = new WeakMap();
var vscPlayerChromeSizes = new WeakMap();
var vscPlayerChromeResizeObserver = null;
var requestIdle =
  typeof window.requestIdleCallback === "function"
    ? window.requestIdleCallback.bind(window)
    : function(callback, options) {
      return setTimeout(callback, (options && options.timeout) || 1);
    };
var controllerLocations = Array.isArray(controllerUtils.controllerLocations)
  ? controllerUtils.controllerLocations.slice()
  : [
    "top-left",
    "top-center",
    "top-right",
    "middle-right",
    "bottom-right",
    "bottom-center",
    "bottom-left",
    "middle-left"
  ];
var defaultControllerLocation =
  controllerUtils.defaultControllerLocation || controllerLocations[0];
var controllerLocationStyles = {
  "top-left": {
    top: "10px",
    left: "15px",
    transform: "translate(0, 0)"
  },
  "top-center": {
    top: "10px",
    left: "50%",
    transform: "translate(-50%, 0)"
  },
  "top-right": {
    top: "10px",
    left: "calc(100% - 10px)",
    transform: "translate(-100%, 0)"
  },
  "middle-right": {
    top: "50%",
    left: "calc(100% - 10px)",
    transform: "translate(-100%, -50%)"
  },
  "bottom-right": {
    top: "calc(100% - 0px)",
    left: "calc(100% - 10px)",
    transform: "translate(-100%, -100%)"
  },
  "bottom-center": {
    top: "calc(100% - 0px)",
    left: "50%",
    transform: "translate(-50%, -100%)"
  },
  "bottom-left": {
    top: "calc(100% - 0px)",
    left: "15px",
    transform: "translate(0, -100%)"
  },
  "middle-left": {
    top: "50%",
    left: "15px",
    transform: "translate(0, -50%)"
  }
};

/* From the shared table in settings-core.js (loaded first by the manifest).
 * `label` is the fallback when ui-icons has no path for the action. */
var controllerButtonDefs = (function() {
  var defs = typeof vscGetButtonDefs === "function" ? vscGetButtonDefs() : {};
  Object.keys(defs).forEach(function(id) {
    defs[id] = {
      label: defs[id].fallbackIcon,
      name: defs[id].title,
      className: defs[id].className
    };
  });
  return defs;
})();

function createDefaultBinding(action, code, value) {
  return {
    action: action,
    code: code,
    value: value,
    force: false,
    predefined: true
  };
}

function defaultKeyBindings(storage) {
  return [
    createDefaultBinding(
      "slower",
      "KeyS",
      Number(storage.speedStep) || 0.1
    ),
    createDefaultBinding(
      "faster",
      "KeyD",
      Number(storage.speedStep) || 0.1
    ),
    createDefaultBinding(
      "rewind",
      "KeyZ",
      Number(storage.rewindTime) || 10
    ),
    createDefaultBinding(
      "advance",
      "KeyX",
      Number(storage.advanceTime) || 10
    ),
    createDefaultBinding(
      "reset",
      "KeyR",
      1.0
    ),
    createDefaultBinding(
      "fast",
      "KeyG",
      Number(storage.fastSpeed) || 1.8
    ),
    createDefaultBinding(
      "move",
      "KeyP",
      0
    ),
    createDefaultBinding(
      "toggleSubtitleNudge",
      "KeyN",
      0
    )
  ];
}

function ensureDefaultKeyBinding(action, code, value) {
  if (tc.settings.keyBindings.some((binding) => binding.action === action)) {
    return false;
  }

  tc.settings.keyBindings.push(
    createDefaultBinding(action, code, value)
  );
  return true;
}

function normalizeControllerLocation(location) {
  return controllerUtils.normalizeControllerLocation(
    location,
    defaultControllerLocation
  );
}

function normalizeControllerMarginPx(value, fallback) {
  return controllerUtils.clampControllerMarginPx(value, fallback);
}

function applyControllerMargins(controller) {
  if (!controller) return;
  var d = tc.settings;
  var loc = controller.dataset.location;
  var manual = controller.dataset.positionMode === "manual";
  var isTopAnchored =
    !manual &&
    (loc === "top-left" ||
      loc === "top-center" ||
      loc === "top-right");
  var isBottomAnchored =
    !manual &&
    (loc === "bottom-right" ||
      loc === "bottom-center" ||
      loc === "bottom-left");
  var isMiddleRow =
    !manual && (loc === "middle-left" || loc === "middle-right");
  var mt = normalizeControllerMarginPx(d.controllerMarginTop, 0);
  var mb = normalizeControllerMarginPx(d.controllerMarginBottom, 65);
  if (isTopAnchored || isBottomAnchored || isMiddleRow) {
    mt = 0;
    mb = 0;
  }
  controller.style.marginTop = mt + "px";
  var ml = normalizeControllerMarginPx(d.controllerMarginLeft, 0);
  var mr = normalizeControllerMarginPx(d.controllerMarginRight, 0);
  if (!manual) {
    ml = 0;
    mr = 0;
  }
  controller.style.marginRight = mr + "px";
  controller.style.marginBottom = mb + "px";
  controller.style.marginLeft = ml + "px";
}

function getNextControllerLocation(location) {
  return controllerUtils.getNextControllerLocation(location);
}

function getControllerElement(videoOrController) {
  if (!videoOrController) return null;

  if (
    videoOrController.shadowRoot &&
    typeof videoOrController.shadowRoot.querySelector === "function"
  ) {
    return videoOrController.shadowRoot.querySelector("#controller");
  }

  if (
    videoOrController.div &&
    videoOrController.div.shadowRoot &&
    typeof videoOrController.div.shadowRoot.querySelector === "function"
  ) {
    return videoOrController.div.shadowRoot.querySelector("#controller");
  }

  return null;
}

function applyControllerLocationToElement(controller, location) {
  if (!controller) return defaultControllerLocation;
  var normalizedLocation = normalizeControllerLocation(location);
  var styles = controllerLocationStyles[normalizedLocation];

  controller.dataset.location = normalizedLocation;
  controller.dataset.positionMode = "anchored";

  var top = styles.top;
  if (
    normalizedLocation === "top-left" ||
    normalizedLocation === "top-center" ||
    normalizedLocation === "top-right"
  ) {
    var insetTop = normalizeControllerMarginPx(
      tc.settings.controllerMarginTop,
      0
    );
    top = "calc(10px + " + insetTop + "px)";
  }
  if (
    normalizedLocation === "bottom-right" ||
    normalizedLocation === "bottom-center" ||
    normalizedLocation === "bottom-left"
  ) {
    var lift = normalizeControllerMarginPx(
      tc.settings.controllerMarginBottom,
      65
    );
    top = "calc(100% - " + lift + "px)";
  }
  // If in fullscreen, move the controller down to avoid overlapping video titles
  if (getFullscreenElement(controller.ownerDocument)) {
    if (normalizedLocation.startsWith("top-")) {
      var insetTopFs = normalizeControllerMarginPx(
        tc.settings.controllerMarginTop,
        0
      );
      top = "calc(63px + " + insetTopFs + "px)";
    }
  }

  controller.style.top = top;
  controller.style.left = styles.left;
  controller.style.transform = styles.transform;

  applyControllerMargins(controller);

  return normalizedLocation;
}

function applyControllerLocation(videoController, location) {
  if (!videoController) return;

  var controller = getControllerElement(videoController);
  if (!controller) return;

  videoController.controllerLocation = applyControllerLocationToElement(
    controller,
    location
  );
}

function captureSiteRuleBase() {
  tc.siteRuleAppliedHref = null;
  tc.siteRuleBase = {
    startHidden: tc.settings.startHidden,
    hideWithControls: tc.settings.hideWithControls,
    hideWithControlsTimer: tc.settings.hideWithControlsTimer,
    controllerLocation: tc.settings.controllerLocation,
    rememberSpeed: tc.settings.rememberSpeed,
    forceLastSavedSpeed: tc.settings.forceLastSavedSpeed,
    audioBoolean: tc.settings.audioBoolean,
    showAmbientLoopControls: tc.settings.showAmbientLoopControls,
    controllerOpacity: tc.settings.controllerOpacity,
    controllerMarginTop: tc.settings.controllerMarginTop,
    controllerMarginBottom: tc.settings.controllerMarginBottom,
    shortcutTargetMode: tc.settings.shortcutTargetMode,
    enableSubtitleNudge: tc.settings.enableSubtitleNudge,
    subtitleNudgeEnabledByDefault: tc.settings.subtitleNudgeEnabledByDefault,
    subtitleNudgeInterval: tc.settings.subtitleNudgeInterval,
    controllerButtons: Array.isArray(tc.settings.controllerButtons)
      ? tc.settings.controllerButtons.slice()
      : tc.settings.controllerButtons,
    keyBindings: Array.isArray(tc.settings.keyBindings)
      ? tc.settings.keyBindings.map(function(binding) {
        return Object.assign({}, binding);
      })
      : tc.settings.keyBindings
  };
}

function resetSettingsFromSiteRuleBase() {
  if (!tc.siteRuleBase) return;
  var base = tc.siteRuleBase;
  tc.settings.startHidden = base.startHidden;
  tc.settings.hideWithControls = base.hideWithControls;
  tc.settings.hideWithControlsTimer = base.hideWithControlsTimer;
  tc.settings.controllerLocation = base.controllerLocation;
  tc.settings.rememberSpeed = base.rememberSpeed;
  tc.settings.forceLastSavedSpeed = base.forceLastSavedSpeed;
  tc.settings.audioBoolean = base.audioBoolean;
  tc.settings.showAmbientLoopControls = base.showAmbientLoopControls;
  tc.settings.controllerOpacity = base.controllerOpacity;
  tc.settings.controllerMarginTop = base.controllerMarginTop;
  tc.settings.controllerMarginBottom = base.controllerMarginBottom;
  tc.settings.shortcutTargetMode = base.shortcutTargetMode;
  tc.settings.enableSubtitleNudge = base.enableSubtitleNudge;
  tc.settings.subtitleNudgeEnabledByDefault = base.subtitleNudgeEnabledByDefault;
  tc.settings.subtitleNudgeInterval = base.subtitleNudgeInterval;
  tc.settings.controllerButtons = Array.isArray(base.controllerButtons)
    ? base.controllerButtons.slice()
    : base.controllerButtons;
  tc.settings.keyBindings = Array.isArray(base.keyBindings)
    ? base.keyBindings.map(function(binding) {
      return Object.assign({}, binding);
    })
    : base.keyBindings;
}

function clearManualControllerPosition(videoController) {
  if (!videoController) return;
  applyControllerLocation(
    videoController,
    videoController.controllerLocation || tc.settings.controllerLocation
  );
}

function convertControllerToManualPosition(videoController) {
  if (!videoController) return null;

  var controller = getControllerElement(videoController);
  if (!controller) return null;

  controller.dataset.positionMode = "manual";

  var offsetParent = controller.offsetParent;
  if (offsetParent) {
    var controllerRect = controller.getBoundingClientRect();
    var offsetParentRect = offsetParent.getBoundingClientRect();

    controller.style.setProperty(
      "left",
      controllerRect.left - offsetParentRect.left + "px",
      "important"
    );
    controller.style.setProperty(
      "top",
      controllerRect.top - offsetParentRect.top + "px",
      "important"
    );
  } else {
    controller.style.setProperty(
      "left",
      controller.offsetLeft + "px",
      "important"
    );
    controller.style.setProperty(
      "top",
      controller.offsetTop + "px",
      "important"
    );
  }
  controller.style.setProperty("transform", "none", "important");

  return controller;
}

function cycleControllerLocation(video) {
  if (!video || !video.vsc) return;

  video.vsc.controllerLocation = getNextControllerLocation(
    video.vsc.controllerLocation || tc.settings.controllerLocation
  );
  clearManualControllerPosition(video.vsc);
}

function inferBindingCode(binding, fallbackCode) {
  return keyBindingUtils.inferBindingCode(binding, fallbackCode);
}

function normalizeStoredBinding(binding, fallbackCode) {
  if (!binding) {
    if (!fallbackCode) return null;
    return {
      code: fallbackCode,
      disabled: false,
      value: 0,
      force: "false",
      predefined: false
    };
  }

  if (
    binding.disabled === true ||
    (binding.code === null &&
      binding.key === null &&
      binding.keyCode === null)
  ) {
    return {
      action: binding.action,
      code: null,
      disabled: true,
      value: keyBindingUtils.sanitizeActionValue(
        binding.action,
        binding.value,
        0
      ),
      force: String(binding.force) === "true" ? "true" : "false",
      predefined: Boolean(binding.predefined)
    };
  }

  var normalizedCode = inferBindingCode(binding, fallbackCode);
  if (!normalizedCode) {
    return null;
  }

  var normalized = {
    action: binding.action,
    code: normalizedCode,
    shiftKey: binding.shiftKey === true,
    altKey: binding.altKey === true,
    disabled: false,
    value: keyBindingUtils.sanitizeActionValue(
      binding.action,
      binding.value,
      0
    ),
    force: String(binding.force) === "true" ? "true" : "false",
    predefined: Boolean(binding.predefined)
  };

  return normalized;
}

function isValidSpeed(speed) {
  return !isNaN(speed) && speed >= MIN_SPEED && speed <= MAX_SPEED;
}

function sanitizeSpeed(speed, fallback) {
  var numericSpeed = Number(speed);
  return isValidSpeed(numericSpeed) ? numericSpeed : fallback;
}

/* This function identifies the video currently represented by a particular
   <video> element.

   getVideoSourceKey() is usually enough for this, but Youtube Shorts reuses
   the same video element (and underlying blob URL) sometimes when it switches
   between Shorts, so identifying a video just by its media URL can cause the
   FPS estimate to be applied to other subsequent shorts that might actually
   have a different FPS.

   This function handles this problem by examining the YouTube Shorts renderer
   and extracting the Short's identifier, and failing back to the page URL when
   it needs to.

   The fallback only needs the visually primary video when a renderer doesn't
   have a usable Short link. Cache that selection across frame callbacks and
   refresh it when navigation or media selection changes.
*/
var frameStepperShortPrimaryCache = {
  href: null,
  mediaCount: -1,
  lastInteractedMedia: null,
  video: null
};

function isFrameStepperShortPrimaryVideo(video) {
  if (tc.mediaElements.length === 1) {
    return tc.mediaElements[0] === video;
  }

  var cache = frameStepperShortPrimaryCache;
  if (
    cache.href !== location.href ||
    cache.mediaCount !== tc.mediaElements.length ||
    cache.lastInteractedMedia !== tc.lastInteractedMedia ||
    !cache.video ||
    !cache.video.isConnected ||
    !cache.video.vsc
  ) {
    cache.href = location.href;
    cache.mediaCount = tc.mediaElements.length;
    cache.lastInteractedMedia = tc.lastInteractedMedia;
    cache.video = getPrimaryVideoElement();
  }
  return cache.video === video;
}

function getFrameStepperIdentity(video) {
  var source = getVideoSourceKey(video);
  if (!isOnYouTube() || !/^\/shorts\//.test(location.pathname)) {
    return source;
  }
  var renderer = video.closest && video.closest("ytd-reel-video-renderer");
  var link = renderer && renderer.querySelector(
    'a[href^="/shorts/"], a[href*="youtube.com/shorts/"]'
  );
  var match = null;
  if (link) {
    try {
      match = new URL(link.href, location.href).pathname.match(/^\/shorts\/([^/?#]+)/);
    } catch (_error) {}
  }
  // Some shorts reuse a blob URL for more than one short
  // Fallback to the page URL only for the currently selected video
  if (!match && (!renderer || isFrameStepperShortPrimaryVideo(video))) {
    match = location.pathname.match(/^\/shorts\/([^/?#]+)/);
  }
  return match ? source + "|short:" + match[1] : source;
}

function isFrameAction(action) {
  return action === "previousFrame" || action === "nextFrame";
}

function hasFrameButton(ids) {
  return Array.isArray(ids) && ids.some(isFrameAction);
}

function frameSteppingConfigured() {
  if (!frameStepper || !isSpeederActiveForCurrentPage()) return false;
  var shortcuts = tc.settings.keyBindings || [];
  if (shortcuts.some(function(binding) {
    return isFrameAction(binding.action) && binding.disabled !== true &&
      typeof binding.code === "string" && binding.code.length > 0;
  })) {
    return true;
  }
  if (hasFrameButton(tc.settings.controllerButtons)) return true;
  if (tc.settings.showPopupControlBar !== false) {
    return hasFrameButton(
      tc.settings.popupMatchHoverControls !== false
        ? tc.settings.controllerButtons
        : tc.settings.popupControllerButtons
    );
  }
  return false;
}

function syncFrameSteppingOnVideo(video) {
  if (!frameStepper || !video || video.nodeName !== "VIDEO") return;
  if (!frameSteppingConfigured()) {
    frameStepper.dispose(video);
    return;
  }
  frameStepper.start(video, getFrameStepperIdentity);
}

function getVideoSourceKey(video) {
  if (!video) return "unknown_src";

  var sourceObject = video.srcObject;
  if (
    sourceObject &&
    (typeof sourceObject === "object" || typeof sourceObject === "function")
  ) {
    if (!vscSourceObjectIds.has(sourceObject)) {
      vscSourceObjectIds.set(sourceObject, vscNextSourceObjectId++);
    }
    return "src_object:" + vscSourceObjectIds.get(sourceObject);
  }

  return video.currentSrc || video.src || "unknown_src";
}

function getControllerTargetSpeed(video) {
  if (!video || !video.vsc) return null;
  if (!isValidSpeed(video.vsc.targetSpeed)) return null;

  var currentSourceKey = getVideoSourceKey(video);
  var targetSourceKey = video.vsc.targetSpeedSourceKey;

  // SPA sites (e.g. YouTube) can reuse the same <video> element.
  // Don't carry controller target speed across a source swap.
  if (
    targetSourceKey &&
    currentSourceKey === "unknown_src" &&
    targetSourceKey !== "unknown_src"
  ) {
    return null;
  }
  if (
    targetSourceKey &&
    currentSourceKey !== "unknown_src" &&
    targetSourceKey !== currentSourceKey
  ) {
    return null;
  }

  return video.vsc.targetSpeed;
}

function getRememberedSpeed(video) {
  if (!tc.settings.rememberSpeed && !tc.settings.forceLastSavedSpeed) {
    return null;
  }

  // Force is deliberately global and must outrank stale per-source memory.
  if (tc.settings.forceLastSavedSpeed && isValidSpeed(tc.settings.lastSpeed)) {
    return tc.settings.lastSpeed;
  }

  var sourceKey = getVideoSourceKey(video);
  if (sourceKey !== "unknown_src") {
    var videoSpeed = tc.settings.speeds[sourceKey];
    if (isValidSpeed(videoSpeed)) return videoSpeed;
  }

  // No per-source entry yet — fall back to the most recently used speed.
  // This ensures e.g. YouTube Shorts carry the user's chosen speed to the
  // next Short even when that exact source URL hasn't been visited before.
  if (isValidSpeed(tc.settings.lastSpeed)) {
    return tc.settings.lastSpeed;
  }
  return null;
}

function getDesiredSpeed(video) {
  if (tc.settings.forceLastSavedSpeed && isValidSpeed(tc.settings.lastSpeed)) {
    return tc.settings.lastSpeed;
  }
  return getControllerTargetSpeed(video) || getRememberedSpeed(video) || 1.0;
}

function isOnYouTube() {
  return /(^|\.)(youtube\.com|youtube-nocookie\.com)$/.test(location.hostname);
}

function isYouTubeNativeSpeedRange(speed) {
  if (speed < YT_NATIVE_MIN || speed > YT_NATIVE_MAX) return false;
  // Check if speed is a multiple of 0.05 (with floating point tolerance)
  var remainder = Math.abs((speed * 100) % (YT_NATIVE_STEP * 100));
  return remainder < 0.01 || remainder > (YT_NATIVE_STEP * 100 - 0.01);
}

function tryYouTubeNativeSpeed(video, speed) {
  if (
    !isOnYouTube() ||
    typeof speed !== "number" ||
    !isFinite(speed) ||
    !isYouTubeNativeSpeedRange(speed)
  ) return false;

  try {
    // YouTube's movie_player element exposes setPlaybackRate() but it's a
    // page-level JS method, not a native DOM method. Content scripts can't
    // see it directly. In Firefox, wrappedJSObject gives access to the
    // page's JS context.
    var player = getYouTubePlayerApi(video);
    if (!player) return false;
    var setPlaybackRate = player.setPlaybackRate;
    if (typeof setPlaybackRate === "function") {
      setPlaybackRate.call(player, speed);
      // Verify YouTube actually accepted the speed (it may silently clamp)
      var actualSpeed = video.playbackRate;
      if (Math.abs(actualSpeed - speed) > 0.01) {
        log("YouTube clamped speed to " + actualSpeed + ", falling back", 4);
        return false;
      }
      log("Used YouTube native setPlaybackRate: " + speed, 4);
      return true;
    }
  } catch (e) {
    log("YouTube native speed failed", 3);
  }
  return false;
}

function isSubtitleNudgeSupported(video) {
  return Boolean(video);
}

function isSubtitleNudgeAvailableForVideo(video) {
  return isSubtitleNudgeSupported(video) && Boolean(tc.settings.enableSubtitleNudge);
}

function isSubtitleNudgeEnabledForVideo(video) {
  if (!isSubtitleNudgeAvailableForVideo(video)) return false;

  if (!video || !video.vsc) {
    return Boolean(tc.settings.subtitleNudgeEnabledByDefault);
  }

  if (typeof video.vsc.subtitleNudgeEnabledOverride === "boolean") {
    return video.vsc.subtitleNudgeEnabledOverride;
  }

  return Boolean(tc.settings.subtitleNudgeEnabledByDefault);
}

function setSubtitleNudgeEnabledForVideo(video, enabled) {
  if (!video || !video.vsc) return false;

  if (!isSubtitleNudgeAvailableForVideo(video)) {
    video.vsc.subtitleNudgeEnabledOverride = null;
    video.vsc.stopSubtitleNudge();
    updateSubtitleNudgeIndicator(video);
    return false;
  }

  var normalizedEnabled = Boolean(enabled);
  video.vsc.subtitleNudgeEnabledOverride = normalizedEnabled;

  if (!normalizedEnabled) {
    video.vsc.stopSubtitleNudge();
  } else if (!video.paused && video.playbackRate !== 1.0) {
    video.vsc.startSubtitleNudge();
  }

  updateSubtitleNudgeIndicator(video);

  // Briefly flash the standalone indicator next to the speed text
  var flashEl = video.vsc.nudgeFlashIndicator;
  if (flashEl) {
    flashEl.classList.add("visible");
    clearTimeout(flashEl._flashTimer);
    flashEl._flashTimer = setTimeout(function() {
      flashEl.classList.remove("visible");
    }, 1500);
  }

  return normalizedEnabled;
}

function renderSubtitleNudgeIndicatorContent(target, isEnabled) {
  if (!target) return;
  var action = isEnabled ? "subtitleNudgeOn" : "subtitleNudgeOff";
  var custom =
    tc.settings.customButtonIcons &&
    tc.settings.customButtonIcons[action] &&
    tc.settings.customButtonIcons[action].svg;
  vscClearElement(target);
  if (custom) {
    var customWrap = vscCreateSvgWrap(
      target.ownerDocument || document,
      custom,
      "vsc-btn-icon"
    );
    if (customWrap) {
      target.appendChild(customWrap);
      return;
    }
  }
  if (typeof vscIconSvgString !== "function") {
    target.textContent = isEnabled ? "✓" : "×";
    return;
  }
  var svg = vscIconSvgString(action, 14);
  if (!svg) {
    target.textContent = isEnabled ? "✓" : "×";
    return;
  }
  var wrap = vscCreateSvgWrap(target.ownerDocument || document, svg, "vsc-btn-icon");
  if (wrap) {
    target.appendChild(wrap);
    return;
  }
  target.textContent = isEnabled ? "✓" : "×";
}

function updateSubtitleNudgeIndicator(video) {
  if (!video || !video.vsc) return;

  var isAvailable = isSubtitleNudgeAvailableForVideo(video);
  var isEnabled = isSubtitleNudgeEnabledForVideo(video);
  var title = !isAvailable
    ? "Subtitle nudge unavailable on this site"
    : isEnabled
      ? "Subtitle nudge enabled"
      : "Subtitle nudge disabled";

  var indicator = video.vsc.subtitleNudgeIndicator;
  if (indicator) {
    renderSubtitleNudgeIndicatorContent(indicator, isEnabled);
    indicator.dataset.enabled = isEnabled ? "true" : "false";
    indicator.dataset.supported = isAvailable ? "true" : "false";
    indicator.title = title;
    indicator.setAttribute("aria-label", title);
  }

  var flashEl = video.vsc.nudgeFlashIndicator;
  if (flashEl) {
    renderSubtitleNudgeIndicatorContent(flashEl, isEnabled);
    flashEl.dataset.enabled = isEnabled ? "true" : "false";
    flashEl.dataset.supported = isAvailable ? "true" : "false";
    flashEl.setAttribute("aria-label", title);
  }
}

function flushPendingLastSpeed() {
  tc.pendingLastSpeedSave = null;
  if (tc.lastSpeedWriteInFlight) return;

  var speedToPersist = tc.pendingLastSpeedValue;
  tc.pendingLastSpeedValue = null;

  if (!isValidSpeed(speedToPersist) || tc.persistedLastSpeed === speedToPersist) {
    return;
  }

  tc.lastSpeedWriteInFlight = true;
  tc.lastSpeedWriteValue = speedToPersist;
  chrome.storage.sync.set({ lastSpeed: speedToPersist }, function() {
    tc.lastSpeedWriteInFlight = false;
    tc.lastSpeedWriteValue = null;
    var retryDelay = 250;
    if (chrome.runtime.lastError) {
      if (tc.lastSpeedSaveRetries < 3) {
        tc.lastSpeedSaveRetries += 1;
        if (!isValidSpeed(tc.pendingLastSpeedValue)) {
          tc.pendingLastSpeedValue = speedToPersist;
        }
        retryDelay = 500 * tc.lastSpeedSaveRetries;
      }
    } else {
      tc.lastSpeedSaveRetries = 0;
      tc.persistedLastSpeed = speedToPersist;
    }

    if (
      isValidSpeed(tc.pendingLastSpeedValue) &&
      tc.pendingLastSpeedValue !== tc.persistedLastSpeed &&
      tc.pendingLastSpeedSave === null
    ) {
      tc.pendingLastSpeedSave = setTimeout(
        flushPendingLastSpeed,
        retryDelay
      );
    } else if (tc.pendingLastSpeedValue === tc.persistedLastSpeed) {
      tc.pendingLastSpeedValue = null;
    }
  });
}

function schedulePersistLastSpeed(speed) {
  if (!isValidSpeed(speed)) return;

  tc.pendingLastSpeedValue = speed;
  if (tc.pendingLastSpeedSave !== null || tc.lastSpeedWriteInFlight) return;
  tc.pendingLastSpeedSave = setTimeout(flushPendingLastSpeed, 250);
}

var MAX_PERSISTED_SOURCE_SPEEDS = 200;

function rememberToggleSpeed(sourceKey, speed) {
  if (!sourceKey || !isValidSpeed(speed)) return;
  lastToggleSpeed[sourceKey] = Number(speed);
}

function isPersistableSourceKey(sourceKey) {
  return Boolean(
    sourceKey &&
      sourceKey !== "unknown_src" &&
      sourceKey.indexOf("src_object:") !== 0 &&
      sourceKey.indexOf("blob:") !== 0 &&
      sourceKey.length <= 2048
  );
}

function buildRememberedSpeedsPayload() {
  var entries = Object.keys(tc.settings.speeds)
    .filter(function(sourceKey) {
      return (
        isPersistableSourceKey(sourceKey) &&
        isValidSpeed(Number(tc.settings.speeds[sourceKey]))
      );
    })
    .map(function(sourceKey) {
      return {
        sourceKey: sourceKey,
        speed: Number(tc.settings.speeds[sourceKey]),
        updatedAt: Number(tc.speedAccessTimes[sourceKey]) || 0
      };
    })
    .sort(function(a, b) {
      return b.updatedAt - a.updatedAt;
    })
    .slice(0, MAX_PERSISTED_SOURCE_SPEEDS);

  var payload = {};
  entries.forEach(function(entry) {
    payload[entry.sourceKey] = {
      speed: entry.speed,
      updatedAt: entry.updatedAt
    };
  });
  return payload;
}

function reconcileRememberedSpeedsAfterStaleWrite() {
  var repairEpoch = tc.rememberedSpeedsWriteEpoch;
  chrome.storage.local.get({ rememberedSpeeds: {} }, function(localStorage) {
    if (
      chrome.runtime.lastError ||
      repairEpoch !== tc.rememberedSpeedsWriteEpoch
    ) {
      return;
    }
    mergeRememberedSpeeds(localStorage && localStorage.rememberedSpeeds);
    var repairedPayload = buildRememberedSpeedsPayload();
    chrome.storage.local.set({ rememberedSpeeds: repairedPayload });
  });
}

// storage.local is shared with normal windows and outlives a private window,
// so the media addresses in the speed map must not be written from one. The
// speeds still apply there until the page closes.
function isPrivateWindow() {
  return Boolean(chrome.extension && chrome.extension.inIncognitoContext);
}

function schedulePersistRememberedSpeeds(forceSave) {
  if (isPrivateWindow()) return;
  if (!tc.settings.rememberSpeed && forceSave !== true) return;
  if (tc.pendingRememberedSpeedsSave !== null) return;
  if (tc.rememberedSpeedsWriteInFlight) {
    tc.pendingRememberedSpeedsSave = setTimeout(function() {
      tc.pendingRememberedSpeedsSave = null;
      schedulePersistRememberedSpeeds(true);
    }, 100);
    return;
  }

  tc.pendingRememberedSpeedsSave = setTimeout(function() {
    tc.pendingRememberedSpeedsSave = null;
    var currentPayload = buildRememberedSpeedsPayload();
    var writeEpoch = tc.rememberedSpeedsWriteEpoch;
    tc.rememberedSpeedsWriteInFlight = {
      epoch: writeEpoch,
      payload: null
    };

    // Merge at write time so independent frame content scripts do not erase
    // each other's more recent source entries.
    chrome.storage.local.get({ rememberedSpeeds: {} }, function(localStorage) {
      if (writeEpoch !== tc.rememberedSpeedsWriteEpoch) {
        tc.rememberedSpeedsWriteInFlight = null;
        return;
      }
      if (chrome.runtime.lastError) {
        tc.rememberedSpeedsWriteInFlight = null;
        if (tc.rememberedSpeedsSaveRetries < 3) {
          tc.rememberedSpeedsSaveRetries += 1;
          schedulePersistRememberedSpeeds(true);
        }
        return;
      }
      var merged = {};
      var existing =
        localStorage &&
        localStorage.rememberedSpeeds &&
        typeof localStorage.rememberedSpeeds === "object"
          ? localStorage.rememberedSpeeds
          : {};

      [existing, currentPayload].forEach(function(sourceMap) {
        Object.keys(sourceMap).forEach(function(sourceKey) {
          var entry = sourceMap[sourceKey];
          if (
            !isPersistableSourceKey(sourceKey) ||
            !entry ||
            !isValidSpeed(Number(entry.speed)) ||
            (tc.rememberedSpeedsResetAt > 0 &&
              (Number(entry.updatedAt) || 0) <= tc.rememberedSpeedsResetAt)
          ) {
            return;
          }
          var previous = merged[sourceKey];
          if (
            !previous ||
            Number(entry.updatedAt) >= Number(previous.updatedAt)
          ) {
            merged[sourceKey] = {
              speed: Number(entry.speed),
              updatedAt: Number(entry.updatedAt) || 0
            };
          }
        });
      });

      var pruned = {};
      Object.keys(merged)
        .sort(function(a, b) {
          return merged[b].updatedAt - merged[a].updatedAt;
        })
        .slice(0, MAX_PERSISTED_SOURCE_SPEEDS)
        .forEach(function(sourceKey) {
          pruned[sourceKey] = merged[sourceKey];
        });
      tc.rememberedSpeedsWriteInFlight.payload = pruned;
      chrome.storage.local.set({ rememberedSpeeds: pruned }, function() {
        var writeBecameStale =
          writeEpoch !== tc.rememberedSpeedsWriteEpoch;
        tc.rememberedSpeedsWriteInFlight = null;
        if (writeBecameStale) {
          reconcileRememberedSpeedsAfterStaleWrite();
          return;
        }
        if (chrome.runtime.lastError) {
          if (tc.rememberedSpeedsSaveRetries < 3) {
            tc.rememberedSpeedsSaveRetries += 1;
            schedulePersistRememberedSpeeds(true);
          }
          return;
        }
        tc.rememberedSpeedsSaveRetries = 0;
      });
    });
  }, 500);
}

function rememberSourceSpeed(video, speed) {
  if (!tc.settings.rememberSpeed || !isValidSpeed(speed)) return;
  var sourceKey = getVideoSourceKey(video);
  if (sourceKey === "unknown_src") return;
  tc.settings.speeds[sourceKey] = Number(speed);
  tc.speedAccessTimes[sourceKey] = Math.max(
    Date.now(),
    tc.rememberedSpeedsResetAt + 1
  );
  if (isPersistableSourceKey(sourceKey)) {
    schedulePersistRememberedSpeeds();
  }
}

function suppressNextNudgeRateChanges(controller, count) {
  if (!controller) return;

  controller.suppressedRateChangeCount =
    (controller.suppressedRateChangeCount || 0) + (count || 2);
  controller.suppressedRateChangeUntil =
    Date.now() + Math.max(250, tc.settings.subtitleNudgeInterval * 4);
}

function shouldIgnoreSuppressedRateChange(video) {
  if (!video || !video.vsc) return false;

  var controller = video.vsc;
  if (
    controller.suppressedRateChangeCount > 0 &&
    controller.suppressedRateChangeUntil >= Date.now()
  ) {
    controller.suppressedRateChangeCount -= 1;
    return true;
  }

  if (controller.suppressedRateChangeUntil < Date.now()) {
    controller.suppressedRateChangeCount = 0;
  }

  return false;
}

function resolveTargetSpeed(video) {
  return getDesiredSpeed(video);
}

function applySourceTransitionPolicy(video, forceUpdate) {
  if (!video || !video.vsc) return;

  // A same-document navigation can change the applicable playback rule before
  // or after the player swaps its source. Always resolve the URL first.
  if (!reapplySiteRulesAndControllerGeometry()) return;
  if (!video.vsc) return;

  var sourceKey = getVideoSourceKey(video);
  if (!forceUpdate && video.vsc.mediaSourceKey === sourceKey) return;

  video.vsc.mediaSourceKey = sourceKey;

  var rememberedSpeed = getRememberedSpeed(video);
  var desiredSpeed = isValidSpeed(rememberedSpeed) ? rememberedSpeed : 1.0;

  video.vsc.targetSpeed = desiredSpeed;
  video.vsc.targetSpeedSourceKey = sourceKey;
  video.vsc.targetSpeedOrigin = isValidSpeed(rememberedSpeed)
    ? "policy"
    : "source-reset";
  if (video.vsc.speedIndicator) {
    video.vsc.speedIndicator.textContent = desiredSpeed.toFixed(2);
  }

  if (isValidSpeed(rememberedSpeed)) {
    extendSpeedRestoreWindow(video);
  }
  if (Math.abs(video.playbackRate - desiredSpeed) > 0.01) {
    setSpeed(video, desiredSpeed, false, false);
  }
}

function extendSpeedRestoreWindow(video, duration) {
  if (!video || !video.vsc) return;

  var restoreDuration = Number(duration) || 1500;
  var restoreUntil = Date.now() + restoreDuration;
  var currentUntil = Number(video.vsc.speedRestoreUntil) || 0;

  video.vsc.speedRestoreUntil = Math.max(currentUntil, restoreUntil);
}

function clearAllSpeedRestoreEnforcement() {
  tc.mediaElements.slice().forEach(function(video) {
    if (!video || !video.vsc) return;
    video.vsc.speedRestoreUntil = 0;
    if (video.vsc.restoreSpeedTimer) {
      clearTimeout(video.vsc.restoreSpeedTimer);
      video.vsc.restoreSpeedTimer = null;
    }
    clearSpeedVerification(video.vsc);
    if (video.vsc.targetSpeedOrigin === "policy") {
      video.vsc.targetSpeed = null;
      video.vsc.targetSpeedSourceKey = null;
      video.vsc.targetSpeedOrigin = null;
      video.vsc.stopSubtitleNudge();
    }
  });
}

function clearSpeedVerification(controller) {
  if (!controller) return;
  if (controller.speedVerificationTimer) {
    clearTimeout(controller.speedVerificationTimer);
  }
  controller.speedVerificationTimer = null;
  controller.speedVerificationTarget = null;
  controller.speedVerificationAttempts = 0;
}

function scheduleSpeedVerification(video, desiredSpeed, resetAttempts) {
  if (!video || !video.vsc || !isValidSpeed(desiredSpeed)) return;
  var controller = video.vsc;
  if (
    resetAttempts === true ||
    controller.speedVerificationTarget !== desiredSpeed
  ) {
    controller.speedVerificationAttempts = 0;
  }
  controller.speedVerificationTarget = desiredSpeed;
  if (controller.speedVerificationTimer) {
    clearTimeout(controller.speedVerificationTimer);
  }

  controller.speedVerificationTimer = setTimeout(function verifySpeed() {
    if (!video.vsc || video.vsc !== controller) return;
    controller.speedVerificationTimer = null;
    var actualSpeed;
    try {
      actualSpeed = Number(video.playbackRate);
    } catch (error) {
      actualSpeed = NaN;
    }
    if (isValidSpeed(actualSpeed) && Math.abs(actualSpeed - desiredSpeed) <= 0.01) {
      clearSpeedVerification(controller);
      return;
    }

    var restoreIsActive =
      Number(controller.speedRestoreUntil) > Date.now();
    var policyIsActive =
      tc.settings.forceLastSavedSpeed ||
      (tc.settings.rememberSpeed && controller.targetSpeedOrigin === "policy");
    if (
      (!restoreIsActive && !policyIsActive) ||
      controller.speedVerificationAttempts >= 3
    ) {
      clearSpeedVerification(controller);
      log(
        `Player rejected playbackRate ${desiredSpeed.toFixed(2)} after verification`,
        3
      );
      return;
    }

    controller.speedVerificationAttempts += 1;
    rememberPendingRateChange(video, desiredSpeed, false);
    try {
      video.playbackRate = desiredSpeed;
    } catch (error) {
      controller.pendingRateChange = null;
      log(`Playback speed verification failed: ${error.message}`, 3);
    }
    scheduleSpeedVerification(video, desiredSpeed, false);
  }, 125 * (Number(controller.speedVerificationAttempts) + 1));
}

function scheduleSpeedRestore(video, desiredSpeed, reason) {
  if (!video || !video.vsc || !isValidSpeed(desiredSpeed)) return;

  if (video.vsc.restoreSpeedTimer) {
    clearTimeout(video.vsc.restoreSpeedTimer);
  }

  video.vsc.restoreSpeedTimer = setTimeout(function() {
    if (!video.vsc) return;

    if (Math.abs(video.playbackRate - desiredSpeed) > 0.01) {
      log(
        `Restoring playbackRate to ${desiredSpeed.toFixed(2)} after ${reason}`,
        4
      );
      setSpeed(video, desiredSpeed, false, false);
    }

    if (video.vsc) {
      video.vsc.restoreSpeedTimer = null;
    }
  }, 0);
}

function rememberPendingRateChange(video, speed, shouldPersist) {
  if (!video || !video.vsc || !isValidSpeed(speed)) return;

  video.vsc.pendingRateChange = {
    speed: Number(speed),
    shouldPersist: shouldPersist === true,
    expiresAt: Date.now() + 1000
  };
}

function takePendingRateChange(video, currentSpeed) {
  if (!video || !video.vsc || !video.vsc.pendingRateChange) return null;

  var pendingRateChange = video.vsc.pendingRateChange;
  if (
    !isValidSpeed(pendingRateChange.speed) ||
    pendingRateChange.expiresAt <= Date.now()
  ) {
    video.vsc.pendingRateChange = null;
    return null;
  }

  if (Math.abs(Number(pendingRateChange.speed) - currentSpeed) > 0.01) {
    return null;
  }

  video.vsc.pendingRateChange = null;
  return pendingRateChange;
}

function matchesKeyBinding(binding, event) {
  return Boolean(
    binding &&
    binding.disabled !== true &&
    typeof binding.code === "string" &&
    binding.code.length > 0 &&
    binding.code === event.code &&
    (binding.shiftKey === true) === event.shiftKey &&
    (binding.altKey === true) === event.altKey
  );
}

function mediaSelector() {
  return tc.settings.audioBoolean ? "video,audio" : "video";
}

function isMediaElement(node) {
  return (
    node &&
    node.nodeType === Node.ELEMENT_NODE &&
    (node.nodeName === "VIDEO" ||
      (node.nodeName === "AUDIO" && tc.settings.audioBoolean))
  );
}

function isMediaSourceAttributeMutation(mutation, media) {
  if (!mutation || mutation.type !== "attributes" || !media) return false;
  if (mutation.target === media) return mutation.attributeName === "src";
  return Boolean(
    mutation.attributeName === "src" &&
      mutation.target &&
      mutation.target.nodeName === "SOURCE" &&
      mutation.target.parentElement === media
  );
}

function observeMediaSourceNodes(media) {
  if (!media || media.vscBootstrapSourceObserver) return;

  var observer = new MutationObserver(function(mutations) {
    if (!media.isConnected) {
      observer.disconnect();
      delete media.vscBootstrapSourceObserver;
      return;
    }
    var sourceChanged = false;
    for (var i = 0; i < mutations.length; i += 1) {
      if (isMediaSourceAttributeMutation(mutations[i], media)) {
        sourceChanged = true;
        break;
      }
    }
    if (sourceChanged) {
      ensureController(media, media.parentElement || media.parentNode);
    }
  });
  media.vscBootstrapSourceObserver = observer;
  observer.observe(media, {
    attributes: true,
    subtree: true,
    attributeFilter: ["src"]
  });
}

function disconnectBootstrapMediaSourceObserver(media) {
  if (!media || !media.vscBootstrapSourceObserver) return;
  media.vscBootstrapSourceObserver.disconnect();
  delete media.vscBootstrapSourceObserver;
}

function clearDeferredMediaCandidates() {
  vscDeferredMediaCandidates.forEach(function(media) {
    disconnectBootstrapMediaSourceObserver(media);
  });
  vscDeferredMediaCandidates.clear();
}

function forgetPlayerChromeVerdict(node) {
  if (!node) return;
  vscPlayerChromeVerdicts.delete(node);
  vscPlayerChromeSizes.delete(node);
  if (vscPlayerChromeResizeObserver) {
    vscPlayerChromeResizeObserver.unobserve(node);
  }
}

function handlePlayerChromeResize(entries) {
  entries.forEach(function(entry) {
    var target = entry.target;
    if (!target.isConnected) {
      forgetPlayerChromeVerdict(target);
      return;
    }
    var rect = entry.contentRect;
    var size = rect ? rect.width + "x" + rect.height : "";
    var previous = vscPlayerChromeSizes.get(target);
    vscPlayerChromeSizes.set(target, size);
    // The first notification after observe() only reports the current size.
    if (previous !== undefined && previous !== size) {
      vscPlayerChromeVerdicts.delete(target);
    }
  });
}

// Returns false when size changes cannot be observed; callers must not cache.
function watchPlayerChromeSize(node) {
  if (vscPlayerChromeSizes.has(node)) return true;
  if (!vscPlayerChromeResizeObserver) {
    if (typeof ResizeObserver !== "function") return false;
    vscPlayerChromeResizeObserver = new ResizeObserver(handlePlayerChromeResize);
  }
  // Observing an already-observed target would queue another initial
  // notification, so register each video once until it is forgotten.
  vscPlayerChromeSizes.set(node, undefined);
  vscPlayerChromeResizeObserver.observe(node);
  return true;
}

function hasInteractivePlayerChrome(node) {
  if (!node || node.nodeName !== "VIDEO") return false;
  if (node.controls === true) return true;

  var sourceKey = node.currentSrc || node.src || "";
  var cached = vscPlayerChromeVerdicts.get(node);
  if (
    cached &&
    cached.parent === node.parentElement &&
    cached.sourceKey === sourceKey
  ) {
    return cached.value;
  }
  var value = measureInteractivePlayerChrome(node);
  if (watchPlayerChromeSize(node)) {
    vscPlayerChromeVerdicts.set(node, {
      parent: node.parentElement,
      sourceKey: sourceKey,
      value: value
    });
  }
  return value;
}

function measureInteractivePlayerChrome(node) {
  if (typeof node.closest === "function") {
    var knownPlayer = node.closest(
      ".html5-video-player, .video-js, .jwplayer, .plyr, " +
        "[class~='video-player'], [data-testid*='video-player'], " +
        "media-player, amp-video"
    );
    if (knownPlayer) return true;
  }

  var ancestor = node.parentElement;
  var videoRect = node.getBoundingClientRect();
  var depth = 0;
  while (ancestor && depth < 4) {
    var ancestorRect = ancestor.getBoundingClientRect();
    if (
      videoRect.width > 0 &&
      videoRect.height > 0 &&
      (ancestorRect.width > Math.max(videoRect.width * 1.75, videoRect.width + 160) ||
        ancestorRect.height > Math.max(videoRect.height * 1.75, videoRect.height + 160))
    ) {
      break;
    }
    if (
      (videoRect.width <= 0 || videoRect.height <= 0) &&
      depth > 1
    ) {
      break;
    }
    try {
      var controls = ancestor.querySelectorAll(
        "button, [role='button'], input[type='range'], [role='slider']"
      );
      for (var i = 0; i < Math.min(controls.length, 40); i += 1) {
        var control = controls[i];
        var description = [
          control.getAttribute("aria-label"),
          control.getAttribute("title"),
          control.getAttribute("data-title-no-tooltip"),
          control.className
        ]
          .filter(Boolean)
          .join(" ");
        if (
          /(^|\b)(play|pause|mute|volume|seek|captions?|subtitles?|fullscreen|full screen)(\b|$)/i.test(
            description
          )
        ) {
          return true;
        }
      }
    } catch (_error) {}
    ancestor = ancestor.parentElement;
    depth += 1;
  }

  return false;
}

function isAmbientLoopMedia(node) {
  var hasAmbientSignature = Boolean(
    node &&
      node.nodeName === "VIDEO" &&
      node.autoplay === true &&
      (node.muted === true || node.defaultMuted === true) &&
      node.loop === true &&
      node.playsInline === true &&
      node.controls !== true
  );
  if (!hasAmbientSignature || tc.settings.showAmbientLoopControls) return false;
  return !hasInteractivePlayerChrome(node);
}

function hasUsableMediaSource(node) {
  if (!isMediaElement(node) || !node.isConnected) return false;
  if (node.currentSrc || node.src || node.srcObject) return true;
  if (typeof node.readyState === "number" && node.readyState > 0) return true;
  if (
    typeof node.networkState === "number" &&
    typeof HTMLMediaElement !== "undefined" &&
    (node.networkState === HTMLMediaElement.NETWORK_IDLE ||
      node.networkState === HTMLMediaElement.NETWORK_LOADING)
  ) {
    return true;
  }

  if (node.querySelectorAll) {
    var sources = node.querySelectorAll("source[src]");
    for (var i = 0; i < sources.length; i += 1) {
      var source = sources[i];
      var src = source.getAttribute("src");
      if (typeof src === "string" && src.trim().length > 0) return true;
    }
  }

  return false;
}

function getControllerStructureSignature() {
  return JSON.stringify({
    buttons: Array.isArray(tc.settings.controllerButtons)
      ? tc.settings.controllerButtons
      : [],
    startHidden: tc.settings.startHidden === true
  });
}

function ensureController(node, parent) {
  if (!tc.runtimeSettingsHydrated) {
    if (
      node &&
      (node.nodeName === "VIDEO" || node.nodeName === "AUDIO") &&
      !tc.pendingMediaCandidateNodes.has(node)
    ) {
      tc.pendingMediaCandidateNodes.add(node);
      tc.pendingMediaCandidates.push({ node: node, parent: parent });
    }
    return null;
  }
  if (!isMediaElement(node)) return null;
  if (typeof tc.videoController === "undefined") defineVideoController();

  // The URL is the only page input to site-rule matching. Reapply once when
  // it changes, while keeping every media discovery path synchronous.
  if (!reapplySiteRulesAndControllerGeometry()) {
    disconnectBootstrapMediaSourceObserver(node);
    vscDeferredMediaCandidates.delete(node);
    if (node.vsc) removeController(node);
    return null;
  }
  if (isAmbientLoopMedia(node)) {
    if (node.vsc) removeController(node);
    disconnectBootstrapMediaSourceObserver(node);
    vscDeferredMediaCandidates.add(node);
    return null;
  }

  if (
    node.vsc &&
    (
      !node.vsc.div ||
      typeof node.vsc.remove !== "function" ||
      node.vsc.structureSignature !== getControllerStructureSignature()
    )
  ) {
    removeController(node);
  }

  if (node.vsc) {
    vscDeferredMediaCandidates.delete(node);
    disconnectBootstrapMediaSourceObserver(node);
    var existingController = node.vsc;
    var hasSource = hasUsableMediaSource(node);
    if (existingController.div) {
      existingController.div.classList.toggle("vsc-nosource", !hasSource);
    }

    var fullscreenElement = getFullscreenElement(node.ownerDocument);
    var normalMount = getControllerMount(node) || parent || node.parentNode;
    if (normalMount) setNormalControllerMount(existingController, normalMount);
    if (
      fullscreenElement &&
      (fullscreenElement === node ||
        isComposedDescendant(node, fullscreenElement))
    ) {
      syncControllerFullscreenMount(existingController);
    } else if (normalMount) {
      remountControllerHost(existingController, normalMount);
    }

    if (hasSource) {
      applySourceTransitionPolicy(node, false);
    }
    return existingController;
  }

  if (!hasUsableMediaSource(node)) {
    vscDeferredMediaCandidates.add(node);
    observeMediaSourceNodes(node);
    log(
      `Deferring controller creation for ${node.tagName}: no usable source yet`,
      5
    );
    return null;
  }

  log(
    `Creating controller for ${node.tagName}: ${node.src || node.currentSrc || "no src"}`,
    4
  );
  try {
    vscDeferredMediaCandidates.delete(node);
    disconnectBootstrapMediaSourceObserver(node);
    node.vsc = new tc.videoController(
      node,
      parent || node.parentElement || node.parentNode
    );
  } catch (error) {
    log(`Unable to create media controller: ${error.message}`, 2);
    removeController(node);
    vscDeferredMediaCandidates.add(node);
    observeMediaSourceNodes(node);
    return null;
  }
  if (!node.vsc || !node.vsc.div) {
    log("Controller initialization returned without a control host", 3);
    removeController(node);
    vscDeferredMediaCandidates.add(node);
    observeMediaSourceNodes(node);
    return null;
  }
  if (
    node.vsc &&
    (tc.settings.rememberSpeed || tc.settings.forceLastSavedSpeed)
  ) {
    scheduleSpeedVerification(node, node.vsc.targetSpeed, true);
  }
  if (node.vsc) syncControllerFullscreenMount(node.vsc);
  return node.vsc;
}

function flushPendingMediaCandidates() {
  var pending = tc.pendingMediaCandidates.splice(0);
  pending.forEach(function(candidate) {
    if (candidate.node) tc.pendingMediaCandidateNodes.delete(candidate.node);
    if (!candidate.node || !candidate.node.isConnected) return;
    ensureController(
      candidate.node,
      candidate.node.parentElement || candidate.parent || candidate.node.parentNode
    );
  });
}

function removeController(node) {
  if (!node) return;
  vscDeferredMediaCandidates.delete(node);
  disconnectBootstrapMediaSourceObserver(node);
  if (!node.isConnected) forgetPlayerChromeVerdict(node);
  if (!node.vsc) return;
  var controller = node.vsc;
  cleanupControllerFullscreenSettle(controller);
  if (typeof controller.remove === "function") {
    try {
      controller.remove();
      return;
    } catch (error) {
      log(`Partial controller cleanup failed: ${error.message}`, 3);
    }
  }
  if (controller.controllerHostCleanup) {
    try {
      controller.controllerHostCleanup(true);
    } catch (_error) {}
    controller.controllerHostCleanup = null;
  }
  unregisterControllerMount(controller, controller.controllerHostMount);
  controller.controllerHostSchedule = null;
  if (controller.div && typeof controller.div.remove === "function") {
    controller.div.remove();
  }
  var index = tc.mediaElements.indexOf(node);
  if (index !== -1) tc.mediaElements.splice(index, 1);
  delete node.vsc;
}

function scanNodeForMedia(node, parent, added) {
  if (!node || typeof node === "function") return;

  if (node.nodeType === Node.DOCUMENT_NODE) {
    scanNodeForMedia(node.body || node.documentElement, node.body, added);
    return;
  }

  if (
    node.nodeType !== Node.ELEMENT_NODE &&
    node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE
  ) {
    return;
  }

  // A removed-node record can represent a move. isConnected works across
  // shadow boundaries; document.body.contains() does not.
  if (!added && node.isConnected) return;

  // Check if the node itself is a media element
  if (isMediaElement(node)) {
    if (added) ensureController(node, parent);
    else removeController(node);
  } else if (node.nodeName === "SOURCE") {
    // Players such as Vidstack often connect an empty <video> and append its
    // <source> later. Retry the owning video when that source becomes usable.
    // A removed <source> reports its former parent as the mutation target.
    var owningMedia = isMediaElement(parent)
      ? parent
      : node.parentElement;
    if (owningMedia) ensureController(owningMedia, owningMedia.parentNode);
  }

  // Use querySelectorAll instead of recursive child walking — the browser's
  // native selector engine is orders of magnitude faster than JS recursion.
  if (typeof node.querySelectorAll === "function") {
    var selector = mediaSelector();
    try {
      var mediaElements = node.querySelectorAll(selector);
      for (var i = 0; i < mediaElements.length; i++) {
        var el = mediaElements[i];
        if (added) ensureController(el, el.parentNode || parent);
        else removeController(el);
      }
    } catch (e) {
      // querySelectorAll may throw on detached or unusual nodes
    }
  }

  // Still need to observe shadow roots for media inside web components
  var shadowRoot = getElementShadowRoot(node);
  if (
    added &&
    (!vscSupportsWeakRootReferences ||
      vscPageHooksSuspended || !window.vscPageShadowBridgeLoaded ||
      Date.now() < vscDetachedShadowRecentUntil) &&
    typeof node.querySelectorAll === "function"
  ) {
    // Without active page hooks, inserted subtrees remain our discovery signal.
    // Active bridges only need this for engines without WeakRef, or briefly
    // after a root was attached to a detached host (it is usually inserted
    // right away). A time window, not a counter, so one never-inserted host
    // cannot keep every insertion on the TreeWalk path forever.
    rescanOpenShadowRoots(node, undefined, false);
  } else if (shadowRoot) {
    observeRoot(shadowRoot);
  }

}

function compactMutationScanCandidates(candidates) {
  var candidateByNode = new Map();
  candidates.forEach(function(candidate) {
    if (!candidate || !candidate.node) return;
    // Keep the latest mutation target for a node that moved more than once.
    candidateByNode.set(candidate.node, candidate);
  });

  var candidateNodes = new Set(candidateByNode.keys());
  return Array.from(candidateByNode.values()).filter(function(candidate) {
    // A light-DOM ancestor scan cannot cross into this node's shadow root.
    // Keep the host as its own scan root so shadow-media detection is unchanged.
    if (getElementShadowRoot(candidate.node)) return true;

    var ancestor = candidate.node.parentNode;
    while (ancestor) {
      if (candidateNodes.has(ancestor)) return false;
      ancestor = ancestor.parentNode;
    }
    return true;
  });
}

function getScanNodeForRoot(root) {
  if (!root) return null;
  if (root.nodeType === Node.DOCUMENT_NODE) {
    return root.body || root.documentElement;
  }
  return root;
}

function rootMayContainMedia(root) {
  if (!root) return false;
  if (root.nodeType === Node.DOCUMENT_NODE) return true;
  // Always scan shadow roots so we can find nested shadow roots or media.
  if (root.host || (typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot)) return true;
  if (typeof root.querySelector !== "function") return true;

  try {
    return Boolean(root.querySelector(mediaSelector()));
  } catch (error) {
    return true;
  }
}


function scanRootForMedia(root) {
  var scanRoot = getScanNodeForRoot(root);
  if (!scanRoot) return;
  scanNodeForMedia(scanRoot, root.host || scanRoot.parentNode || scanRoot, true);
}

function rescanOpenShadowRoots(root, visited, rescanObserved) {
  var scanRoot = getScanNodeForRoot(root);
  if (!scanRoot || typeof scanRoot.querySelectorAll !== "function") return 0;
  var seen = visited || new WeakSet();
  var hosts = [];
  var discoveredRoots = 0;

  if (scanRoot.nodeType === Node.ELEMENT_NODE && getElementShadowRoot(scanRoot)) {
    hosts.push(scanRoot);
  }
  try {
    var doc = scanRoot.ownerDocument || scanRoot;
    var walker = doc.createTreeWalker(scanRoot, NodeFilter.SHOW_ELEMENT);
    var element;
    while ((element = walker.nextNode())) {
      if (getElementShadowRoot(element)) hosts.push(element);
    }
  } catch (_error) {
    return 0;
  }

  hosts.forEach(function(host) {
    var shadowRoot = getElementShadowRoot(host);
    if (
      !shadowRoot ||
      seen.has(shadowRoot) ||
      isSpeederControllerShadowRoot(shadowRoot)
    ) {
      return;
    }
    seen.add(shadowRoot);
    if (!vscObservedRoots.has(shadowRoot)) discoveredRoots += 1;
    if (
      rescanObserved !== false ||
      !vscObservedRoots.has(shadowRoot) ||
      !shadowRoot.vscMutationObserverAttached
    ) {
      observeRoot(shadowRoot);
    }
    discoveredRoots += rescanOpenShadowRoots(shadowRoot, seen, rescanObserved);
  });
  return discoveredRoots;
}

function isSpeederControllerHost(node) {
  return Boolean(node && node.vscControllerHost === true);
}

function rescanShadowRootsForAction() {
  if (
    (!vscPageHooksSuspended && window.vscPageShadowBridgeLoaded) ||
    !tc.runtimeSettingsHydrated || !isSpeederActiveForCurrentPage()
  ) {
    return false;
  }
  var now = Date.now();
  if (vscLastActionShadowRescanAt !== null && now - vscLastActionShadowRescanAt < 2000) {
    return false;
  }
  vscLastActionShadowRescanAt = now;
  rescanOpenShadowRoots(document);
  return true;
}

function isSpeederControllerShadowRoot(root) {
  return Boolean(
    root &&
      root.host &&
      isSpeederControllerHost(root.host)
  );
}

function isObservedRootConnected(root) {
  if (!root) return false;
  try {
    return Boolean(
      root.nodeType === Node.DOCUMENT_NODE ||
        root.isConnected ||
        (root.host &&
          (root.host.isConnected ||
            (root.host.ownerDocument &&
              root.host.ownerDocument.contains(root.host)))) ||
        (root.ownerDocument && root.ownerDocument.contains(root))
    );
  } catch (_error) {
    return true;
  }
}

function trackObservedRoot(root) {
  if (
    !root ||
    root.nodeType === Node.DOCUMENT_NODE ||
    root.vscObservedRootTracked
  ) {
    return;
  }

  root.vscObservedRootTracked = true;
  vscObservedRootList.push(createObservedRootReference(root));
}

function forEachTrackedObservedRoot(callback) {
  var retainedRootReferences = [];
  vscObservedRootList.forEach(function(rootReference) {
    var root = dereferenceObservedRoot(rootReference);
    if (!root) return;
    if (isSpeederControllerShadowRoot(root)) {
      root.vscObservedRootTracked = false;
      return;
    }
    if (callback(root) !== false) {
      retainedRootReferences.push(rootReference);
    }
  });
  vscObservedRootList = retainedRootReferences;
}

function createObservedRootReference(root) {
  return vscSupportsWeakRootReferences ? new WeakRef(root) : root;
}

function dereferenceObservedRoot(rootReference) {
  return vscSupportsWeakRootReferences ? rootReference.deref() : rootReference;
}

function trackSuspendedObservedRoot(root) {
  if (!root || vscSuspendedObservedRoots.has(root)) return;
  vscSuspendedObservedRoots.add(root);
  vscSuspendedObservedRootList.push(createObservedRootReference(root));
}

function forgetSuspendedObservedRoot(root) {
  if (!root) return;
  vscSuspendedObservedRoots.delete(root);
  vscSuspendedObservedRootList = vscSuspendedObservedRootList.filter(
    function(rootReference) {
      var suspendedRoot = dereferenceObservedRoot(rootReference);
      return suspendedRoot && suspendedRoot !== root;
    }
  );
}

function suspendRootMutationObserver(root, retainForReconnect) {
  if (root && vscShadowBridgeListenerRoots.has(root)) {
    root.removeEventListener("speeder-shadow-root-attached", handlePageShadowRootAttached, true);
    vscShadowBridgeListenerRoots.delete(root);
  }
  if (retainForReconnect !== false) trackSuspendedObservedRoot(root);
  var observer = root && root.vscMutationObserver;
  if (!observer) return;
  observer.disconnect();
  if (typeof observer.takeRecords === "function") observer.takeRecords();
  root.vscMutationObserver = null;
  root.vscMutationObserverAttached = false;
}

function reconcileObservedRootConnections(doc, scanAllConnected) {
  forEachTrackedObservedRoot(function(root) {
    var connected = isObservedRootConnected(root);
    if (!connected) {
      // Weak references preserve detached/reinserted custom elements without
      // retaining them. On older engines, release the strong fallback entry;
      // an insertion scan will rediscover the open root if it returns.
      suspendRootMutationObserver(root, vscSupportsWeakRootReferences);
      if (!vscSupportsWeakRootReferences) {
        forgetSuspendedObservedRoot(root);
        root.vscObservedRootTracked = false;
        return false;
      }
      return true;
    }
    if (
      doc &&
      root.ownerDocument !== doc &&
      (!root.host || root.host.ownerDocument !== doc)
    ) {
      return;
    }

    setupListener(root);
    attachMediaDetectionListeners(root);
    vscSuspendedObservedRoots.delete(root);
    var wasObservingMutations = root.vscMutationObserverAttached === true;
    if (!wasObservingMutations) attachMutationObserver(root);
    if (scanAllConnected || !wasObservingMutations) {
      scanRootForMedia(root);
    }
    return true;
  });
}

function resumeSuspendedObservedRoots(doc) {
  var retainedSuspendedRootReferences = [];
  vscSuspendedObservedRootList.forEach(function(rootReference) {
    var root = dereferenceObservedRoot(rootReference);
    if (!root || isSpeederControllerShadowRoot(root)) return;
    if (!vscSuspendedObservedRoots.has(root)) return;
    if (!isObservedRootConnected(root)) {
      retainedSuspendedRootReferences.push(rootReference);
      return;
    }
    if (
      doc &&
      root.ownerDocument !== doc &&
      (!root.host || root.host.ownerDocument !== doc)
    ) {
      retainedSuspendedRootReferences.push(rootReference);
      return;
    }

    vscSuspendedObservedRoots.delete(root);
    setupListener(root);
    attachMediaDetectionListeners(root);
    if (!root.vscMutationObserverAttached) attachMutationObserver(root);
    scanRootForMedia(root);
  });
  vscSuspendedObservedRootList = retainedSuspendedRootReferences;
}

function getObservedRootDocument(root) {
  if (!root) return null;
  if (root.nodeType === Node.DOCUMENT_NODE) return root;
  return root.ownerDocument || (root.host && root.host.ownerDocument) || null;
}

function rescanObservedMediaRoots(doc) {
  reconcileObservedRootConnections(doc, true);
}

function handlePageShadowRootAttached(event) {
  var path = typeof event.composedPath === "function" ? event.composedPath() : [];
  var host = path[0] || event.target;
  var root = getElementShadowRoot(host);
  if (!root) return;
  try {
    observeRoot(root);
  } catch (error) {
    log(`Unable to observe page-created shadow root: ${error.message}`, 3);
  }
}

function attachShadowBridgeListener(root) {
  if (!root.host || vscShadowBridgeListenerRoots.has(root)) return;
  // Inside a closed ancestor the original host is still visible in the path.
  root.addEventListener("speeder-shadow-root-attached", handlePageShadowRootAttached, true);
  vscShadowBridgeListenerRoots.add(root);
}

function observeRoot(root) {
  if (!root || isSpeederControllerShadowRoot(root)) return;
  if (isDiscoveryInactive()) {
    // Remember the root without observing it, so reactivation can resume it.
    // The document itself is rescanned via vscMediaDiscoveryDeactivated.
    if (root.nodeType !== Node.DOCUMENT_NODE) {
      trackObservedRoot(root);
      trackSuspendedObservedRoot(root);
    }
    return;
  }
  attachShadowBridgeListener(root);

  var isConnected = isObservedRootConnected(root);

  if (!vscObservedRoots.has(root)) {
    vscObservedRoots.add(root);
  }
  trackObservedRoot(root);

  if (isConnected) {
    setupListener(root);
    attachMediaDetectionListeners(root);
    if (!root.vscMutationObserverAttached) attachMutationObserver(root);
    vscSuspendedObservedRoots.delete(root);
  } else {
    trackSuspendedObservedRoot(root);
  }

  if (
    isConnected &&
    (!vscConnectedScannedRoots.has(root) || isShadowRootNode(root))
  ) {
    vscConnectedScannedRoots.add(root);
    if (rootMayContainMedia(root)) {
      scanRootForMedia(root);
    }
  }
}

function markPageShadowBridgeReady() {
  if (vscPageHooksSuspended || vscPageHooksInactive) {
    document.dispatchEvent(new Event("speeder-restore-page-hooks"));
    return;
  }
  // Close the small interval between the pre-injection discovery pass and the
  // page-world attachShadow patch becoming active. This runs at document_start
  // while the tree is still small and replaces the old delayed whole-page scan.
  rescanOpenShadowRoots(document, undefined, false);
  window.vscPageShadowBridgeLoaded = true;
  window.vscPageShadowBridgeRetries = 0;
  clearTimeout(window.vscPageShadowBridgeRetryTimer);
  if (window.vscPageNavigationApiBridgeLoaded) stopLocationWatch();
  if (Array.isArray(window.vscBoundedShadowFallbackTimers)) {
    window.vscBoundedShadowFallbackTimers.forEach(function(timer) {
      clearTimeout(timer);
    });
    window.vscBoundedShadowFallbackTimers.length = 0;
  }
}

function installPageShadowBridge() {
  if (vscPageHooksSuspended || vscPageHooksInactive || window.vscPageShadowBridgeRequested) return;

  if (!window.vscPageBridgeListenersAttached) {
    window.vscPageBridgeListenersAttached = true;
    document.addEventListener(
      "speeder-shadow-root-attached",
      handlePageShadowRootAttached,
      true
    );
    document.addEventListener("speeder-detached-shadow-root-attached", function() {
      vscDetachedShadowRecentUntil = Date.now() + 30000;
    }, true);
    document.addEventListener(
      "speeder-location-changed",
      function(event) {
        scheduleNavigationRescan(event);
      },
      true
    );
    document.addEventListener(
      "speeder-page-navigation-api-ready",
      function() {
        if (vscPageHooksSuspended || vscPageHooksInactive) return;
        window.vscPageNavigationApiBridgeLoaded = true;
        if (window.vscPageShadowBridgeLoaded) stopLocationWatch();
      },
      true
    );
    document.addEventListener(
      "speeder-page-bridge-ready",
      markPageShadowBridgeReady,
      true
    );
  }

  function handleBridgeFailure() {
    if (vscPageHooksSuspended || vscPageHooksInactive || window.vscPageShadowBridgeScript !== bridge) return;
    window.vscPageShadowBridgeRequested = false;
    window.vscPageShadowBridgeRetries =
      (Number(window.vscPageShadowBridgeRetries) || 0) + 1;
    startBoundedShadowFallback();
    if (window.vscPageShadowBridgeRetries > 3) return;
    clearTimeout(window.vscPageShadowBridgeRetryTimer);
    window.vscPageShadowBridgeRetryTimer = setTimeout(function() {
      installPageShadowBridge();
    }, 250 * window.vscPageShadowBridgeRetries);
  }

  var parent = document.documentElement || document.head;
  if (!parent) {
    if (!window.vscPageShadowBridgeRetryAttached) {
      window.vscPageShadowBridgeRetryAttached = true;
      var retryBridgeInstall = function() {
        if (document.documentElement || document.head) {
          document.removeEventListener("readystatechange", retryBridgeInstall);
          document.removeEventListener("DOMContentLoaded", retryBridgeInstall);
          installPageShadowBridge();
        }
      };
      document.addEventListener("readystatechange", retryBridgeInstall);
      document.addEventListener("DOMContentLoaded", retryBridgeInstall);
    }
    return;
  }
  try {
    // Discover roots that genuinely predate document_start now, while the DOM
    // is still small. Connected hosts report their roots; detached-host signals
    // enable bounded discovery within subsequently inserted subtrees.
    if (!window.vscInitialShadowDiscoveryComplete) {
      window.vscInitialShadowDiscoveryComplete = true;
      rescanOpenShadowRoots(document, undefined, false);
    }
    var bridge = document.createElement("script");
    window.vscPageShadowBridgeScript = bridge;
    bridge.src = chrome.runtime.getURL("content/shadow-bridge.js");
    bridge.async = false;
    bridge.addEventListener("load", function() {
      bridge.remove();
      if (!window.vscPageShadowBridgeLoaded) handleBridgeFailure();
    });
    bridge.addEventListener("error", function() {
      bridge.remove();
      handleBridgeFailure();
    });
    window.vscPageShadowBridgeRequested = true;
    parent.appendChild(bridge);
    // The bridge reports future roots, but cannot report roots that existed
    // before the extension loaded. Keep one bounded initial discovery pass.
    startBoundedShadowFallback();
  } catch (error) {
    handleBridgeFailure();
    log(`Unable to install page shadow bridge: ${error.message}`, 3);
  }
}

function startBoundedShadowFallback() {
  if (window.vscBoundedShadowFallbackTimers && window.vscBoundedShadowFallbackTimers.length) return;
  window.vscBoundedShadowFallbackStarted = true;
  window.vscBoundedShadowFallbackTimers = [3000, 10000, 30000].map(function(delay) {
    return setTimeout(function() {
      requestIdle(function() {
        if (!document.body || window.vscPageShadowBridgeLoaded) return;
        if (isDiscoveryInactive()) return;
        rescanOpenShadowRoots(document, undefined, false);
      }, { timeout: 2000 });
    }, delay);
  });
}

/* Log levels */
function log(message, level) {
  var verbosity = tc.settings.logLevel;
  if (typeof level === "undefined") level = tc.settings.defaultLogLevel;
  if (verbosity >= level) {
    let prefix = "[VSC] ";
    if (level === 2) console.log(prefix + "ERROR: " + message);
    else if (level === 3) console.log(prefix + "WARNING: " + message);
    else if (level === 4) console.log(prefix + "INFO: " + message);
    else if (level === 5) console.log(prefix + "DEBUG: " + message);
    else if (level === 6) {
      console.log(prefix + "DEBUG (VERBOSE): " + message);
      console.trace();
    }
  }
}

function cloneRuntimeStorageSnapshot(storage) {
  if (typeof vscClonePlainData === "function") {
    return vscClonePlainData(storage || {});
  }
  try {
    return JSON.parse(JSON.stringify(storage || {}));
  } catch (_error) {
    return Object.assign({}, storage || {});
  }
}

function runtimeStorageSnapshotsEqual(left, right) {
  if (typeof vscAreComparableValuesEqual === "function") {
    return vscAreComparableValuesEqual(left || {}, right || {});
  }
  try {
    return JSON.stringify(left || {}) === JSON.stringify(right || {});
  } catch (_error) {
    return false;
  }
}

function hydrateRuntimeSettings(rawStorage, options) {
  var config = options || {};
  tc.rawSyncSettingsSnapshot = cloneRuntimeStorageSnapshot(rawStorage || {});
  var storage =
    typeof vscExpandStoredSettings === "function"
      ? vscExpandStoredSettings(rawStorage || {})
      : Object.assign({}, tc.settings, rawStorage || {});
  var storedBindings = Array.isArray(storage.keyBindings)
    ? storage.keyBindings
    : [];

  tc.settings.keyBindings = storedBindings
    .map(function(binding) {
      return normalizeStoredBinding(binding);
    })
    .filter(Boolean);

  if (tc.settings.keyBindings.length === 0) {
    tc.settings.keyBindings = defaultKeyBindings(storage);
  }

  var unsavedLastSpeed = isValidSpeed(tc.pendingLastSpeedValue)
    ? Number(tc.pendingLastSpeedValue)
    : tc.lastSpeedWriteInFlight && isValidSpeed(tc.lastSpeedWriteValue)
      ? Number(tc.lastSpeedWriteValue)
      : null;
  var hasPendingLastSpeed = Boolean(
    config.preservePendingLastSpeed && isValidSpeed(unsavedLastSpeed)
  );
  var storedLastSpeed = Number(storage.lastSpeed);
  var nextLastSpeed = hasPendingLastSpeed
    ? unsavedLastSpeed
    : storedLastSpeed;

  if (!isValidSpeed(nextLastSpeed)) {
    log(`Invalid lastSpeed detected: ${storage.lastSpeed}, resetting to 1.0`, 3);
    nextLastSpeed = 1.0;
    if (!hasPendingLastSpeed) {
      chrome.storage.sync.set({ lastSpeed: 1.0 });
    }
  }
  tc.settings.lastSpeed = nextLastSpeed;
  if (isValidSpeed(storedLastSpeed)) {
    tc.persistedLastSpeed = storedLastSpeed;
  } else if (!hasPendingLastSpeed) {
    tc.persistedLastSpeed = nextLastSpeed;
  }

  [
    "rememberSpeed", "forceLastSavedSpeed", "audioBoolean", "showAmbientLoopControls",
    "enabled", "startHidden", "hideWithControls", "hideWithControlsTimer",
    "controllerLocation", "controllerOpacity", "shortcutTargetMode",
    "enableSubtitleNudge", "subtitleNudgeEnabledByDefault", "subtitleNudgeInterval",
    "subtitleNudgeAmount"
  ].forEach(function(key) {
    tc.settings[key] = storage[key];
  });
  tc.settings.controllerMarginTop = normalizeControllerMarginPx(
    storage.controllerMarginTop,
    getSharedDefault("controllerMarginTop", 0)
  );
  tc.settings.controllerMarginRight = normalizeControllerMarginPx(
    storage.controllerMarginRight,
    getSharedDefault("controllerMarginRight", 0)
  );
  tc.settings.controllerMarginBottom = normalizeControllerMarginPx(
    storage.controllerMarginBottom,
    getSharedDefault("controllerMarginBottom", 65)
  );
  tc.settings.controllerMarginLeft = normalizeControllerMarginPx(
    storage.controllerMarginLeft,
    getSharedDefault("controllerMarginLeft", 0)
  );
  tc.settings.siteRules = Array.isArray(storage.siteRules)
    ? storage.siteRules.map(function(rule) {
      return rule && typeof rule === "object" ? Object.assign({}, rule) : rule;
    })
    : getSharedDefault("siteRules", []);
  tc.settings.controllerButtons = Array.isArray(storage.controllerButtons)
    ? storage.controllerButtons.slice()
    : getSharedDefault("controllerButtons", []);
  tc.settings.popupControllerButtons = Array.isArray(storage.popupControllerButtons)
    ? storage.popupControllerButtons.slice()
    : getSharedDefault("popupControllerButtons", []);
  tc.settings.popupMatchHoverControls = storage.popupMatchHoverControls !== false;
  tc.settings.showPopupControlBar = storage.showPopupControlBar !== false;

  var addedDefaultBinding = false;
  addedDefaultBinding =
    ensureDefaultKeyBinding("display", "KeyV", 0) || addedDefaultBinding;
  addedDefaultBinding =
    ensureDefaultKeyBinding("move", "KeyP", 0) || addedDefaultBinding;
  addedDefaultBinding =
    ensureDefaultKeyBinding("toggleSubtitleNudge", "KeyN", 0) ||
    addedDefaultBinding;

  if (addedDefaultBinding && config.persistMissingBindings !== false) {
    chrome.storage.sync.set({ keyBindings: tc.settings.keyBindings });
  }

  // Capture only freshly hydrated global values. Calling this while a current
  // route's overrides are still applied would promote those overrides into the
  // global base and leak them into the next SPA route.
  captureSiteRuleBase();
  return storage;
}

function replaceRememberedSpeeds(rememberedSpeeds) {
  Object.keys(tc.settings.speeds).forEach(function(sourceKey) {
    if (isPersistableSourceKey(sourceKey)) {
      delete tc.settings.speeds[sourceKey];
      delete tc.speedAccessTimes[sourceKey];
    }
  });

  var sourceMap =
    rememberedSpeeds && typeof rememberedSpeeds === "object"
      ? rememberedSpeeds
      : {};
  Object.keys(sourceMap).forEach(function(sourceKey) {
    var storedEntry = sourceMap[sourceKey];
    var storedSpeed =
      storedEntry && typeof storedEntry === "object"
        ? Number(storedEntry.speed)
        : Number(storedEntry);
    var storedUpdatedAt =
      storedEntry && typeof storedEntry === "object"
        ? Number(storedEntry.updatedAt) || 0
        : 0;
    if (
      !isPersistableSourceKey(sourceKey) ||
      !isValidSpeed(storedSpeed) ||
      (tc.rememberedSpeedsResetAt > 0 &&
        storedUpdatedAt <= tc.rememberedSpeedsResetAt)
    ) {
      return;
    }
    tc.settings.speeds[sourceKey] = storedSpeed;
    tc.speedAccessTimes[sourceKey] = storedUpdatedAt;
  });
}

function mergeRememberedSpeeds(rememberedSpeeds) {
  var sourceMap =
    rememberedSpeeds && typeof rememberedSpeeds === "object"
      ? rememberedSpeeds
      : {};
  Object.keys(sourceMap).forEach(function(sourceKey) {
    var storedEntry = sourceMap[sourceKey];
    var storedSpeed =
      storedEntry && typeof storedEntry === "object"
        ? Number(storedEntry.speed)
        : Number(storedEntry);
    var storedUpdatedAt =
      storedEntry && typeof storedEntry === "object"
        ? Number(storedEntry.updatedAt) || 0
        : 0;
    if (
      !isPersistableSourceKey(sourceKey) ||
      !isValidSpeed(storedSpeed) ||
      (tc.rememberedSpeedsResetAt > 0 &&
        storedUpdatedAt <= tc.rememberedSpeedsResetAt)
    ) {
      return;
    }

    var currentUpdatedAt = Number(tc.speedAccessTimes[sourceKey]) || 0;
    if (
      !isValidSpeed(Number(tc.settings.speeds[sourceKey])) ||
      storedUpdatedAt >= currentUpdatedAt
    ) {
      tc.settings.speeds[sourceKey] = storedSpeed;
      tc.speedAccessTimes[sourceKey] = storedUpdatedAt;
    }
  });
}

function rememberedSpeedsPayloadMatches(sourceMap, expectedPayload) {
  var actual = sourceMap && typeof sourceMap === "object" ? sourceMap : {};
  var expected =
    expectedPayload && typeof expectedPayload === "object"
      ? expectedPayload
      : {};
  var actualKeys = Object.keys(actual).filter(function(sourceKey) {
    return isPersistableSourceKey(sourceKey);
  });
  var expectedKeys = Object.keys(expected);
  if (actualKeys.length !== expectedKeys.length) return false;

  return expectedKeys.every(function(sourceKey) {
    var actualEntry = actual[sourceKey];
    var expectedEntry = expected[sourceKey];
    return Boolean(
      actualEntry &&
        expectedEntry &&
        Number(actualEntry.speed) === Number(expectedEntry.speed) &&
        (Number(actualEntry.updatedAt) || 0) ===
          (Number(expectedEntry.updatedAt) || 0)
    );
  });
}

function clearRememberedSpeedsInMemory(resetAt) {
  tc.rememberedSpeedsWriteEpoch += 1;
  if (tc.pendingRememberedSpeedsSave !== null) {
    clearTimeout(tc.pendingRememberedSpeedsSave);
    tc.pendingRememberedSpeedsSave = null;
  }
  tc.rememberedSpeedsSaveRetries = 0;
  var preserveAfter = Number(resetAt) || 0;
  Object.keys(tc.settings.speeds).forEach(function(sourceKey) {
    if (!isPersistableSourceKey(sourceKey)) return;
    if (
      preserveAfter > 0 &&
      (Number(tc.speedAccessTimes[sourceKey]) || 0) > preserveAfter
    ) {
      return;
    }
    delete tc.settings.speeds[sourceKey];
    delete tc.speedAccessTimes[sourceKey];
  });
}

function applyRememberedSpeedsResetMarker(value) {
  var resetAt = Number(value) || 0;
  if (resetAt <= tc.rememberedSpeedsResetAt) return false;
  tc.rememberedSpeedsResetAt = resetAt;
  clearRememberedSpeedsInMemory(resetAt);
  return true;
}

function applyCustomButtonIcons(customButtonIcons) {
  tc.settings.customButtonIcons = vscNormalizeLocalSettings({
    customButtonIcons: customButtonIcons || {}
  }).customButtonIcons;
  if (!tc.mediaElements || !tc.mediaElements.length) return;

  tc.mediaElements.forEach(function(video) {
    if (!video.vsc || !video.vsc.div) return;
    var doc = video.ownerDocument;
    var shadow = video.vsc.div.shadowRoot;
    if (!shadow) return;
    shadow.querySelectorAll("button[data-action]").forEach(function(btn) {
      var act = btn.dataset.action;
      if (!act) return;
      var svg =
        tc.settings.customButtonIcons &&
        tc.settings.customButtonIcons[act] &&
        tc.settings.customButtonIcons[act].svg;
      vscClearElement(btn);
      if (svg) {
        var customWrap = vscCreateSvgWrap(doc, svg, "vsc-btn-icon");
        if (customWrap) {
          btn.appendChild(customWrap);
        } else {
          var customDef = controllerButtonDefs[act];
          btn.textContent = (customDef && customDef.label) || "?";
        }
      } else if (typeof vscIconWrap === "function") {
        var wrap = vscIconWrap(doc, act, 14);
        if (wrap) {
          btn.appendChild(wrap);
        } else {
          var defaultDef = controllerButtonDefs[act];
          btn.textContent = (defaultDef && defaultDef.label) || "?";
        }
      } else {
        var fallbackDef = controllerButtonDefs[act];
        btn.textContent = (fallbackDef && fallbackDef.label) || "?";
      }
    });
    updateSubtitleNudgeIndicator(video);
  });
}

function scheduleRuntimeSettingsReload() {
  var reloadGeneration =
    (Number(window.vscSettingsReloadGeneration) || 0) + 1;
  window.vscSettingsReloadGeneration = reloadGeneration;
  clearTimeout(window.vscSettingsReloadTimer);
  clearTimeout(window.vscSettingsReloadRetryTimer);
  window.vscSettingsReloadTimer = setTimeout(function() {
    window.vscSettingsReloadTimer = null;
    chrome.storage.sync.get(null, function(rawStorage) {
      if (reloadGeneration !== window.vscSettingsReloadGeneration) return;
      if (chrome.runtime.lastError) {
        if (tc.settingsReloadRetries < 3) {
          tc.settingsReloadRetries += 1;
          window.vscSettingsReloadRetryTimer = setTimeout(function() {
            if (reloadGeneration === window.vscSettingsReloadGeneration) {
              scheduleRuntimeSettingsReload();
            }
          }, 250 * tc.settingsReloadRetries);
        }
        return;
      }
      tc.settingsReloadRetries = 0;
      if (
        runtimeStorageSnapshotsEqual(
          rawStorage || {},
          tc.rawSyncSettingsSnapshot || {}
        )
      ) {
        return;
      }
      var wasForceEnabled = tc.settings.forceLastSavedSpeed === true;
      var wasRememberEnabled = tc.settings.rememberSpeed === true;
      hydrateRuntimeSettings(rawStorage || {}, {
        preservePendingLastSpeed: true,
        persistMissingBindings: false
      });
      applySiteRuleOverrides();
      if (
        (wasForceEnabled && !tc.settings.forceLastSavedSpeed) ||
        (wasRememberEnabled && !tc.settings.rememberSpeed)
      ) {
        clearAllSpeedRestoreEnforcement();
      }
      initializeWhenReady(document, true);
    });
  }, 75);
}

function loadInitialLocalSettings(attempt, callback) {
  chrome.storage.local.get(
    ["customButtonIcons", "rememberedSpeeds", "rememberedSpeedsResetAt"],
    function(localStorage) {
      var readFailed = Boolean(chrome.runtime.lastError);
      if (readFailed && attempt < 3) {
        setTimeout(function() {
          loadInitialLocalSettings(attempt + 1, callback);
        }, 100 * (attempt + 1));
        return;
      }
      callback(readFailed ? {} : localStorage || {}, readFailed);
    }
  );
}

function beginStartupStorageWatch() {
  if (
    window.vscStartupStorageListener ||
    !chrome.storage ||
    !chrome.storage.onChanged
  ) {
    return;
  }

  window.vscStartupStorageChanges = { sync: false, local: false };
  window.vscStartupStorageListener = function(_changes, area) {
    if (
      window.vscStartupStorageChanges &&
      (area === "sync" || area === "local")
    ) {
      window.vscStartupStorageChanges[area] = true;
    }
  };
  chrome.storage.onChanged.addListener(window.vscStartupStorageListener);
}

function finishStartupStorageWatch() {
  var changes = window.vscStartupStorageChanges || {
    sync: true,
    local: true
  };
  if (
    window.vscStartupStorageListener &&
    chrome.storage &&
    chrome.storage.onChanged &&
    typeof chrome.storage.onChanged.removeListener === "function"
  ) {
    chrome.storage.onChanged.removeListener(window.vscStartupStorageListener);
  }
  window.vscStartupStorageListener = null;
  window.vscStartupStorageChanges = null;
  return changes;
}

// Install the page-world bridge immediately — before any async operations — so
// we catch shadow roots created while chrome.storage.sync.get is pending.
// Sites like archive.org create Lit/LitElement shadow DOMs during page load.
// Content scripts only see Xray-wrapped prototypes, so the attachShadow hook
// must live in the page world (shadow-bridge.js) to observe page calls.
if (!vscIsChallengeDocument) {
  watchChallengeResources();
  installPageShadowBridge();
}

function loadInitialRuntimeSettings(attempt) {
  chrome.storage.sync.get(null, function(rawStorage) {
  var initialSyncReadFailed = Boolean(chrome.runtime.lastError);
  if (initialSyncReadFailed && attempt < 3) {
    setTimeout(function() {
      loadInitialRuntimeSettings(attempt + 1);
    }, 100 * (attempt + 1));
    return;
  }
  hydrateRuntimeSettings(rawStorage || {});
  if (chrome.runtime && typeof chrome.runtime.sendMessage === "function") {
    chrome.runtime.sendMessage({ action: "get_tab_pause_state" }, function(response) {
      if (!chrome.runtime.lastError && response) {
        applyTabPausedState(response.paused === true);
      }
    });
  }
  // Add a listener for messages from the popup.
  // We use a global flag to ensure the listener is only attached once.
  if (!window.vscMessageListener) {
    chrome.runtime.onMessage.addListener(
      function(request, sender, sendResponse) {
        if (request.action === "set_tab_paused") {
          applyTabPausedState(request.paused === true);
          sendResponse({ paused: tc.tabPaused });
          return false;
        }
        if (request.action === "rescan_page") {
          log("Re-scan command received from popup.", 4);
          initializeWhenReady(document, true);
          sendResponse({ status: "complete" });
          return false;
        }
        if (request.action === "get_speed") {
          // Do not sendResponse in frames with no media — only one response is
          // accepted tab-wide, and the top frame often wins before an iframe.
          var videoGs = getPrimaryVideoElement();
          if (!videoGs && rescanShadowRootsForAction()) videoGs = getPrimaryVideoElement();
          if (!videoGs) return false;
          sendResponse({
            speed: videoGs.playbackRate,
            frameToken: tc.frameToken,
            diagnostics: getDiagnosticsSnapshot(videoGs),
            forceLastSavedSpeed: tc.settings.forceLastSavedSpeed === true,
            forceLastSavedSpeedControlledBySiteRule: Boolean(
              tc.activeSiteRule &&
                tc.activeSiteRule.forceLastSavedSpeed !== undefined
            )
          });
          return false;
        }
        if (request.action === "get_page_context") {
          sendResponse({ url: location.href });
          return false;
        }
        if (request.action === "set_force_last_saved_speed") {
          var forceEnabled = Boolean(request.enabled);
          if (tc.siteRuleBase) {
            tc.siteRuleBase.forceLastSavedSpeed = forceEnabled;
          }
          // Site rules own the effective per-page value. The popup changes the
          // global base, then this reapplication keeps both paths consistent.
          applySiteRuleOverrides();
          var forceVideo = getPrimaryVideoElement();
          if (!forceVideo && rescanShadowRootsForAction()) forceVideo = getPrimaryVideoElement();
          if (tc.settings.forceLastSavedSpeed) {
            tc.mediaElements.forEach(function(video) {
              if (!video || !video.vsc) return;
              setSpeed(video, tc.settings.lastSpeed, false, false);
              video.vsc.targetSpeedOrigin = "policy";
              extendSpeedRestoreWindow(video);
            });
          }
          sendResponse({
            enabled: tc.settings.forceLastSavedSpeed,
            speed: forceVideo ? forceVideo.playbackRate : null
          });
          return false;
        }
        if (request.action === "run_action") {
          if (
            request.targetFrameToken &&
            request.targetFrameToken !== tc.frameToken
          ) {
            return false;
          }
          if (
            !isSpeederActiveForCurrentPage()
          ) {
            return false;
          }
          var value = request.value;
          if (value === undefined || value === null) {
            value = getKeyBindings(request.actionName, "value");
          }
          runAction(request.actionName, value);
          var videoAfter = getPrimaryVideoElement();
          if (!videoAfter) return false;
          sendResponse({
            speed: videoAfter.playbackRate
          });
          return false;
        }
        return false;
      }
    );

    // Set the flag to prevent adding the listener again.
    window.vscMessageListener = true;
  }
  loadInitialLocalSettings(0, function(loc, initialLocalReadFailed) {
      applyCustomButtonIcons(loc && loc.customButtonIcons);

      applyRememberedSpeedsResetMarker(
        loc && loc.rememberedSpeedsResetAt
      );
      replaceRememberedSpeeds(loc && loc.rememberedSpeeds);

    if (!window.vscCustomIconListener) {
      window.vscCustomIconListener = true;
      chrome.storage.onChanged.addListener(function(changes, area) {
        if (area === "sync") {
          var changedKeys = Object.keys(changes || {});
          var isLastSpeedOnly =
            changedKeys.length === 1 && changedKeys[0] === "lastSpeed";
          if (isLastSpeedOnly) {
            var changedLastSpeed = Number(changes.lastSpeed.newValue);
            if (isValidSpeed(changedLastSpeed)) {
              if (tc.rawSyncSettingsSnapshot) {
                tc.rawSyncSettingsSnapshot.lastSpeed = changedLastSpeed;
              }
              tc.persistedLastSpeed = changedLastSpeed;
              var newerLocalLastSpeed = isValidSpeed(tc.pendingLastSpeedValue)
                ? Number(tc.pendingLastSpeedValue)
                : tc.lastSpeedWriteInFlight &&
                    isValidSpeed(tc.lastSpeedWriteValue)
                  ? Number(tc.lastSpeedWriteValue)
                  : null;
              if (
                isValidSpeed(newerLocalLastSpeed) &&
                newerLocalLastSpeed !== changedLastSpeed
              ) {
                return;
              }
              tc.settings.lastSpeed = changedLastSpeed;
              if (tc.settings.forceLastSavedSpeed) {
                tc.mediaElements.slice().forEach(applyRememberedSpeedPolicy);
              }
            }
            return;
          }

          var managedKeys =
            typeof vscGetManagedSyncKeys === "function"
              ? vscGetManagedSyncKeys()
              : [
                "enabled",
                "rememberSpeed",
                "forceLastSavedSpeed",
                "siteRules"
              ];
          if (
            changedKeys.some(function(key) {
              return managedKeys.indexOf(key) !== -1;
            })
          ) {
            // Options persistence may emit a set followed by a remove. Re-read
            // the final sparse state after the burst instead of reconstructing
            // settings from partial change records.
            scheduleRuntimeSettingsReload();
          }
          return;
        }

        if (area !== "local") return;
        if (changes.rememberedSpeedsResetAt) {
          window.vscRememberedSpeedsGeneration =
            (Number(window.vscRememberedSpeedsGeneration) || 0) + 1;
          applyRememberedSpeedsResetMarker(
            changes.rememberedSpeedsResetAt.newValue
          );
        }
        if (changes.rememberedSpeeds) {
          window.vscRememberedSpeedsGeneration =
            (Number(window.vscRememberedSpeedsGeneration) || 0) + 1;
          var changedRememberedSpeeds = changes.rememberedSpeeds.newValue;
          var inFlightRememberedSpeedsWrite =
            tc.rememberedSpeedsWriteInFlight;
          if (
            inFlightRememberedSpeedsWrite &&
            inFlightRememberedSpeedsWrite.epoch !==
              tc.rememberedSpeedsWriteEpoch &&
            inFlightRememberedSpeedsWrite.payload &&
            rememberedSpeedsPayloadMatches(
              changedRememberedSpeeds,
              inFlightRememberedSpeedsWrite.payload
            )
          ) {
            return;
          }
          if (
            !changedRememberedSpeeds ||
            typeof changedRememberedSpeeds !== "object" ||
            Object.keys(changedRememberedSpeeds).length === 0
          ) {
            clearRememberedSpeedsInMemory(tc.rememberedSpeedsResetAt);
            if (Object.keys(buildRememberedSpeedsPayload()).length > 0) {
              schedulePersistRememberedSpeeds(true);
            }
          } else {
            // Merge rather than replace: another frame can write while this
            // frame still has a newer per-source speed queued. If the storage
            // snapshot is missing one of our newer entries, self-heal it with a
            // merged write instead of silently losing either frame's intent.
            mergeRememberedSpeeds(changedRememberedSpeeds);
            var expectedRememberedSpeeds = buildRememberedSpeedsPayload();
            if (
              !rememberedSpeedsPayloadMatches(
                changedRememberedSpeeds,
                expectedRememberedSpeeds
              )
            ) {
              schedulePersistRememberedSpeeds(true);
            }
          }
        }
        if (!changes.customButtonIcons) return;
        window.vscCustomIconGeneration =
          (Number(window.vscCustomIconGeneration) || 0) + 1;
        var nv = changes.customButtonIcons.newValue;
        applyCustomButtonIcons(nv);
      });
    }
      // A temporary listener covered the gap before the durable listener above
      // was registered. Verify storage only when it actually changed during
      // startup instead of issuing two extra reads in every frame.
      var startupStorageChanges = finishStartupStorageWatch();
      if (initialSyncReadFailed) startupStorageChanges.sync = true;
      if (initialLocalReadFailed) startupStorageChanges.local = true;
      if (startupStorageChanges.sync) scheduleRuntimeSettingsReload();
      if (startupStorageChanges.local) {
        var customIconGeneration =
          Number(window.vscCustomIconGeneration) || 0;
        var rememberedSpeedsGeneration =
          Number(window.vscRememberedSpeedsGeneration) || 0;
        loadInitialLocalSettings(
          0,
          function(latestLocal, latestLocalReadFailed) {
            if (latestLocalReadFailed) return;
            if (
              customIconGeneration ===
              (Number(window.vscCustomIconGeneration) || 0)
            ) {
              var latestCustomButtonIcons =
                (latestLocal && latestLocal.customButtonIcons) || {};
              if (
                !runtimeStorageSnapshotsEqual(
                  latestCustomButtonIcons,
                  tc.settings.customButtonIcons || {}
                )
              ) {
                applyCustomButtonIcons(latestCustomButtonIcons);
              }
            }
            if (
              rememberedSpeedsGeneration ===
              (Number(window.vscRememberedSpeedsGeneration) || 0)
            ) {
              var resetMarkerChanged = applyRememberedSpeedsResetMarker(
                latestLocal && latestLocal.rememberedSpeedsResetAt
              );
              var latestRememberedSpeeds =
                latestLocal && latestLocal.rememberedSpeeds;
              var currentRememberedSpeeds = buildRememberedSpeedsPayload();
              var rememberedSpeedsChanged = !rememberedSpeedsPayloadMatches(
                latestRememberedSpeeds,
                currentRememberedSpeeds
              );
              if (rememberedSpeedsChanged) {
                mergeRememberedSpeeds(latestRememberedSpeeds);
                schedulePersistRememberedSpeeds(true);
              }
              if (
                (resetMarkerChanged || rememberedSpeedsChanged) &&
                (tc.settings.rememberSpeed || tc.settings.forceLastSavedSpeed)
              ) {
                tc.mediaElements.slice().forEach(applyRememberedSpeedPolicy);
              }
            }
          }
        );
      }
      tc.runtimeSettingsHydrated = true;
      applySiteRuleOverrides();
      initializeWhenReady(document);
    });
  });
}

// Install before async settings hydration so SPA-owned window capture handlers
// cannot hide later key events from Speeder.
if (!vscIsChallengeDocument) {
  attachKeydownListeners(document);
  beginStartupStorageWatch();
  loadInitialRuntimeSettings(0);
}

function getKeyBindings(action, what = "value") {
  try {
    return tc.settings.keyBindings.find((item) => item.action === action)[what];
  } catch (e) {
    return false;
  }
}

// The controller's shadow root is open, so a <link> to a moz-extension:// URL
// would expose the per-install UUID to the page (and require the stylesheet to
// be web-accessible). Load the CSS text once from the content script instead.
var vscShadowCssText = null;
var vscShadowCssRequest = null;
var vscPendingShadowStyles = new Set();
// Until the real stylesheet arrives, keep the controller invisible rather than
// flashing unstyled buttons over the video. The host is already positioned by
// inject.css and its inline styles.
var vscShadowCssPlaceholder = "#controller{visibility:hidden!important}";

function loadControllerShadowCss() {
  if (vscShadowCssText !== null || vscShadowCssRequest) return;
  if (typeof fetch !== "function") return;
  try {
    vscShadowCssRequest = fetch(chrome.runtime.getURL("content/shadow.css"))
      .then(function(response) {
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.text();
      })
      .then(function(text) {
        vscShadowCssText = text;
        vscPendingShadowStyles.forEach(function(style) {
          style.textContent = text;
        });
        vscPendingShadowStyles.clear();
      })
      .catch(function(error) {
        // Let the next controller creation retry.
        vscShadowCssRequest = null;
        log(`Unable to load controller stylesheet: ${error.message}`, 3);
      });
  } catch (error) {
    vscShadowCssRequest = null;
    log(`Unable to load controller stylesheet: ${error.message}`, 3);
  }
}

function createControllerShadowStyle(doc) {
  var style = doc.createElement("style");
  if (vscShadowCssText !== null) {
    style.textContent = vscShadowCssText;
    return style;
  }
  style.textContent = vscShadowCssPlaceholder;
  vscPendingShadowStyles.add(style);
  loadControllerShadowCss();
  return style;
}

function createControllerButton(doc, action, label, className) {
  var button = doc.createElement("button");
  var name = controllerButtonDefs[action] && controllerButtonDefs[action].name;
  button.type = "button";
  button.dataset.action = action;
  button.setAttribute("aria-label", name || action);
  button.title = name || action;
  var custom =
    tc.settings.customButtonIcons &&
    tc.settings.customButtonIcons[action] &&
    tc.settings.customButtonIcons[action].svg;
  if (custom) {
    var customWrap = vscCreateSvgWrap(doc, custom, "vsc-btn-icon");
    if (customWrap) {
      button.appendChild(customWrap);
    } else {
      button.textContent = label || "?";
    }
  } else if (typeof vscIconWrap === "function") {
    var wrap = vscIconWrap(doc, action, 14);
    if (wrap) {
      button.appendChild(wrap);
    } else {
      button.textContent = label || "?";
    }
  } else {
    button.textContent = label || "?";
  }
  if (className) {
    button.className = className;
  }
  return button;
}

function createsControllerStackingContext(element) {
  if (!element || !element.ownerDocument) return false;

  var win = element.ownerDocument.defaultView || window;
  var style = win.getComputedStyle(element);
  var position = style.position;
  var zIndex = style.zIndex;
  var contain = style.contain || "";
  var willChange = style.willChange || "";

  return (
    style.isolation === "isolate" ||
    position === "fixed" ||
    position === "sticky" ||
    (position && position !== "static" && zIndex && zIndex !== "auto") ||
    (style.opacity !== "" && Number(style.opacity) < 1) ||
    (style.transform && style.transform !== "none") ||
    (style.filter && style.filter !== "none") ||
    (style.perspective && style.perspective !== "none") ||
    contain.indexOf("paint") !== -1 ||
    contain.indexOf("layout") !== -1 ||
    willChange.indexOf("transform") !== -1 ||
    willChange.indexOf("opacity") !== -1
  );
}

function getSharedOverlayMount(mount, videoRect) {
  if (!mount || !mount.parentElement || !videoRect) return null;
  if (videoRect.width <= 0 || videoRect.height <= 0) return null;

  var parent = mount.parentElement;
  var parentRect = parent.getBoundingClientRect();
  var widthLimit = Math.max(videoRect.width * 1.35, videoRect.width + 80);
  var heightLimit = Math.max(videoRect.height * 1.35, videoRect.height + 80);
  var tightlyContainsVideo =
    parentRect.left <= videoRect.left + 1 &&
    parentRect.top <= videoRect.top + 1 &&
    parentRect.right >= videoRect.right - 1 &&
    parentRect.bottom >= videoRect.bottom - 1 &&
    parentRect.width <= widthLimit &&
    parentRect.height <= heightLimit;
  if (!tightlyContainsVideo) return null;

  var siblings = Array.from(parent.children || []);
  var hasCoveringSibling = siblings.some(function(sibling) {
    if (sibling === mount || sibling.classList.contains("vsc-controller")) {
      return false;
    }
    var rect = sibling.getBoundingClientRect();
    var overlapWidth = Math.max(
      0,
      Math.min(rect.right, videoRect.right) - Math.max(rect.left, videoRect.left)
    );
    var overlapHeight = Math.max(
      0,
      Math.min(rect.bottom, videoRect.bottom) - Math.max(rect.top, videoRect.top)
    );
    return (
      overlapWidth >= videoRect.width * 0.75 &&
      overlapHeight >= videoRect.height * 0.75
    );
  });

  return hasCoveringSibling ? parent : null;
}

function isShadowRootNode(node) {
  return Boolean(
    node &&
      node.nodeType === Node.DOCUMENT_FRAGMENT_NODE &&
      node.host &&
      node.host.nodeType === Node.ELEMENT_NODE
  );
}

function getElementShadowRoot(element) {
  // Only HTML author-shadow hosts may be inspected. Firefox 150 also exposes
  // UA widget roots (including inputs/media) via openOrClosedShadowRoot:
  // https://bugzilla.mozilla.org/show_bug.cgi?id=2035665
  // Retaining those roots and reading .host after widget teardown can crash
  // Gecko; a try/catch cannot catch a native crash. Guard before either getter.
  if (
    !element ||
    element.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
    !element.localName ||
    (!vscAuthorShadowHostNames.has(element.localName) &&
      element.localName.indexOf("-") === -1)
  ) {
    return null;
  }
  try {
    return element.openOrClosedShadowRoot || element.shadowRoot || null;
  } catch (_error) {
    return element.shadowRoot || null;
  }
}

function isComposedDescendant(node, ancestor) {
  if (!node || !ancestor) return false;
  if (node === ancestor) return true;
  if (typeof ancestor.contains === "function" && ancestor.contains(node)) {
    return true;
  }

  var current = node;
  var visited = new Set();
  while (current && !visited.has(current) && visited.size < 10000) {
    if (current === ancestor) return true;
    visited.add(current);
    if (current.assignedSlot) {
      current = current.assignedSlot;
    } else if (current.parentElement) {
      current = current.parentElement;
    } else {
      var root =
        typeof current.getRootNode === "function" ? current.getRootNode() : null;
      current = root && root.host ? root.host : null;
    }
  }
  return false;
}

function getControllerGeometryMount(mount) {
  return isShadowRootNode(mount) ? mount.host : mount;
}

// When the video is absolutely positioned inside a static mount, its size is
// resolved against a positioned ancestor, not the mount. Making the mount
// positioned would swap that containing block: on TikTok the mount is 0px tall,
// so the video's height:100% collapses to 0 and only the still placeholder
// stays visible while audio keeps playing. In that case our absolutely
// positioned host, a sibling of the video, already shares the video's
// containing block: measure against it and leave the mount alone.
function getSharedOutOfFlowContainingBlock(video, geometryMount, wrapper) {
  if (!video || !geometryMount || video.parentNode !== geometryMount) return null;
  if (wrapper && wrapper.parentNode && wrapper.parentNode !== geometryMount) {
    return null;
  }
  var win = (video.ownerDocument && video.ownerDocument.defaultView) || window;
  if (win.getComputedStyle(geometryMount).position !== "static") return null;
  if (win.getComputedStyle(video).position !== "absolute") return null;
  var containingBlock = video.offsetParent;
  if (!containingBlock || containingBlock === geometryMount) return null;
  if (win.getComputedStyle(containingBlock).position === "static") return null;
  return containingBlock;
}

function isDocumentLevelMount(element) {
  var doc = element && element.ownerDocument;
  return Boolean(
    doc && (element === doc.body || element === doc.documentElement)
  );
}

// Mirrors the common CSS rules that make an element the containing block of
// its absolutely positioned descendants.
function establishesAbsoluteContainingBlock(element, win) {
  var style = win.getComputedStyle(element);
  if (style.position && style.position !== "static") return true;
  if (style.transform && style.transform !== "none") return true;
  if (style.perspective && style.perspective !== "none") return true;
  if (style.filter && style.filter !== "none") return true;
  if (/\b(?:layout|paint|strict|content)\b/.test(style.contain || "")) {
    return true;
  }
  return /\b(?:transform|perspective|filter)\b/.test(style.willChange || "");
}

// A host mounted on <body> or <html> (media not yet in the page, or the
// insertion fallback) must not make that element positioned: it would move
// the containing block of every absolutely positioned element of the page
// that relies on the viewport, and the cleanup could not restore it while any
// other controller exists, since every host lives inside <body>. Measure the
// host against the containing block it already has instead: the nearest
// document-level element that establishes one, else the initial containing
// block (returned as null).
function getDocumentMountContainingBlock(geometryMount, win) {
  for (
    var element = geometryMount;
    element && element.nodeType === 1;
    element = element.parentElement
  ) {
    if (establishesAbsoluteContainingBlock(element, win)) return element;
  }
  return null;
}

function getInitialContainingBlockRect(win) {
  var root = win.document.documentElement;
  var left = -(Number(win.scrollX) || 0);
  var top = -(Number(win.scrollY) || 0);
  var width = (root && root.clientWidth) || win.innerWidth || 0;
  var height = (root && root.clientHeight) || win.innerHeight || 0;
  return {
    left: left,
    top: top,
    right: left + width,
    bottom: top + height,
    width: width,
    height: height
  };
}

function setNormalControllerMount(videoController, mount) {
  videoController.normalControllerMount = mount;
  // A fallback mount may not contain the media (e.g. a detached parent
  // hint). Only invalidate containment for mounts that owned the media.
  videoController.normalMountContainedMedia = isComposedDescendant(
    videoController.video,
    getControllerGeometryMount(mount)
  );
}

function isNativeMediaDocument(doc) {
  return Boolean(
    doc &&
      (doc.mozSyntheticDocument === true ||
        /^(?:video\/|audio\/|application\/ogg(?:;|$))/i.test(doc.contentType || ""))
  );
}

function getControllerMount(video, boundary) {
  if (!video) return null;

  // In fullscreen, mount at the promoted top-layer boundary. The normal size
  // heuristic is intentionally skipped: letterboxed/portrait video providers
  // can be much smaller than a full-player gesture pane sibling.
  if (
    boundary &&
    (boundary === video || isComposedDescendant(video, boundary))
  ) {
    // A VIDEO is a replaced element; author children appended inside it are
    // fallback content and are not painted. Direct-media fullscreen uses a
    // top-layer popover instead, while this function keeps a renderable DOM
    // mount as its ownership/geometry anchor.
    if (boundary === video) {
      return video.vsc && video.vsc.normalControllerMount
        ? video.vsc.normalControllerMount
        : getControllerMount(video);
    }
    if (
      boundary.shadowRoot &&
      isComposedDescendant(video, boundary.shadowRoot)
    ) {
      return boundary.shadowRoot;
    }
    return boundary;
  }

  if (isNativeMediaDocument(video.ownerDocument)) {
    return video.ownerDocument.body;
  }

  // YouTube's .html5-video-container is often absolutely laid out and can
  // report a zero-height box even while its video is visibly playing. The
  // surrounding .html5-video-player is the real player/overlay boundary for
  // watch pages, Shorts, and hover-preview #inline-preview-player instances.
  // Keep every subsequent remount on that canonical boundary; otherwise an
  // event-driven ensureController call can undo the constructor's YouTube
  // mount and hide the controller in the zero-height inner container.
  if (isOnYouTube() && typeof video.closest === "function") {
    var youTubePlayerMount = video.closest(".html5-video-player");
    if (youTubePlayerMount) return youTubePlayerMount;
  }

  if (!video.parentElement) {
    var directRoot =
      typeof video.getRootNode === "function" ? video.getRootNode() : null;
    return isShadowRootNode(directRoot) ? directRoot : null;
  }

  var videoRect = video.getBoundingClientRect();
  var mount = video.parentElement;
  var candidate = mount;
  var depth = 0;

  // Usually stay inside the immediate local stacking boundary so a max-z-index
  // host cannot escape over page headers. The exception is a tightly-sized
  // shared player whose covering gesture/click pane is a sibling of that
  // boundary; mount one level up so the controller can win hit-testing.
  if (createsControllerStackingContext(mount)) {
    return getSharedOverlayMount(mount, videoRect) || mount;
  }

  // Player click-catchers are often siblings of the video's immediate parent.
  // Climb through tightly-sized wrappers so our host shares their stacking
  // context, but stop before broad page-layout containers.
  while (candidate && candidate.parentElement && depth < 5) {
    var next = candidate.parentElement;
    var nextRect = next.getBoundingClientRect();
    var widthLimit = Math.max(videoRect.width * 1.35, videoRect.width + 80);
    var heightLimit = Math.max(videoRect.height * 1.35, videoRect.height + 80);
    var containsVideo =
      nextRect.left <= videoRect.left + 1 &&
      nextRect.top <= videoRect.top + 1 &&
      nextRect.right >= videoRect.right - 1 &&
      nextRect.bottom >= videoRect.bottom - 1;

    if (
      videoRect.width <= 0 ||
      videoRect.height <= 0 ||
      !containsVideo ||
      nextRect.width > widthLimit ||
      nextRect.height > heightLimit
    ) {
      break;
    }

    mount = next;
    candidate = next;
    depth += 1;

    // Never climb out of a player-owned stacking context. Doing so lets the
    // controller's high local z-index escape above sticky page headers.
    if (createsControllerStackingContext(next)) break;
  }

  return mount;
}

function getFullscreenElement(doc) {
  if (!doc) return null;
  var element = (
    doc.fullscreenElement ||
    doc.webkitFullscreenElement ||
    doc.mozFullScreenElement ||
    doc.msFullscreenElement ||
    null
  );
  var visited = new Set();
  while (element && !visited.has(element) && visited.size < 10000) {
    visited.add(element);
    var root = getElementShadowRoot(element);
    var inner = root && (root.fullscreenElement || root.webkitFullscreenElement || root.mozFullScreenElement);
    if (!inner) break;
    element = inner;
  }
  return element;
}

function positionControllerHost(wrapper, video, mount) {
  if (!wrapper || !video || !mount || !wrapper.isConnected) return;

  var geometryMount = getControllerGeometryMount(mount);
  if (!geometryMount || typeof geometryMount.getBoundingClientRect !== "function") {
    return;
  }
  var videoRect = video.getBoundingClientRect();
  cacheVideoRect(wrapper, video, videoRect);
  if (
    wrapper.classList.contains("vsc-fullscreen-popover") ||
    wrapper.classList.contains("vsc-media-document")
  ) {
    if (videoRect.width <= 0 || videoRect.height <= 0) {
      wrapper.classList.add("vsc-geometry-hidden");
      wrapper.style.setProperty("display", "none", "important");
      return;
    }
    wrapper.classList.remove("vsc-geometry-hidden");
    wrapper.style.removeProperty("display");
    wrapper.style.setProperty("left", videoRect.left + "px", "important");
    wrapper.style.setProperty("top", videoRect.top + "px", "important");
    wrapper.style.setProperty("width", videoRect.width + "px", "important");
    wrapper.style.setProperty("height", videoRect.height + "px", "important");
    return;
  }
  geometryMount =
    getSharedOutOfFlowContainingBlock(video, geometryMount, wrapper) ||
    geometryMount;
  var hostWin =
    (video.ownerDocument && video.ownerDocument.defaultView) || window;
  var useInitialContainingBlock = false;
  if (isDocumentLevelMount(geometryMount)) {
    geometryMount = getDocumentMountContainingBlock(geometryMount, hostWin);
    useInitialContainingBlock = !geometryMount;
  }
  var mountRect = useInitialContainingBlock
    ? getInitialContainingBlockRect(hostWin)
    : geometryMount.getBoundingClientRect();
  if (
    videoRect.width <= 0 ||
    videoRect.height <= 0 ||
    mountRect.width <= 0 ||
    mountRect.height <= 0
  ) {
    wrapper.classList.add("vsc-geometry-hidden");
    wrapper.style.setProperty("display", "none", "important");
    wrapper.style.setProperty("width", "0px", "important");
    wrapper.style.setProperty("height", "0px", "important");
    return;
  }

  wrapper.classList.remove("vsc-geometry-hidden");
  wrapper.style.removeProperty("display");

  // Convert viewport pixels back into the mount's CSS pixel space. This keeps
  // the overlay aligned even when a player or ancestor is scaled.
  // The initial containing block is unscaled and already scroll-adjusted.
  var box = useInitialContainingBlock ? {} : geometryMount;
  var mountWidth = box.offsetWidth || mountRect.width || 1;
  var mountHeight = box.offsetHeight || mountRect.height || 1;
  var scaleX = mountRect.width > 0 ? mountRect.width / mountWidth : 1;
  var scaleY = mountRect.height > 0 ? mountRect.height / mountHeight : 1;
  var left =
    (videoRect.left - mountRect.left) / scaleX -
    (box.clientLeft || 0) +
    (box.scrollLeft || 0);
  var top =
    (videoRect.top - mountRect.top) / scaleY -
    (box.clientTop || 0) +
    (box.scrollTop || 0);

  wrapper.style.setProperty("left", left + "px", "important");
  wrapper.style.setProperty("top", top + "px", "important");
  wrapper.style.setProperty(
    "width",
    videoRect.width / scaleX + "px",
    "important"
  );
  wrapper.style.setProperty(
    "height",
    videoRect.height / scaleY + "px",
    "important"
  );
}

function configureControllerAutoHide(videoController, wrapper, force) {
  if (!videoController || !wrapper) return;
  var signature = JSON.stringify([
    tc.settings.hideWithControls === true,
    Number(tc.settings.hideWithControlsTimer) || 2
  ]);
  var ytPlayer = isOnYouTube() ? videoController.video.closest(".html5-video-player") : null;
  if (force !== true && videoController.autoHideSettingsSignature === signature &&
      videoController.youTubeAutoHidePlayer === ytPlayer) {
    return;
  }

  if (videoController.youTubeAutoHideObserver) {
    videoController.youTubeAutoHideObserver.disconnect();
    videoController.youTubeAutoHideObserver = null;
  }
  if (videoController.youTubeAutoHideCleanup) {
    videoController.youTubeAutoHideCleanup();
    videoController.youTubeAutoHideCleanup = null;
  }
  videoController.youTubeAutoHidePlayer = null;
  videoController.syncYouTubeAutoHide = null;
  if (videoController.genericAutoHideCleanup) {
    videoController.genericAutoHideCleanup();
    videoController.genericAutoHideCleanup = null;
  }

  wrapper.classList.remove("ytp-autohide", "vsc-idle-hidden");
  videoController.autoHideSettingsSignature = signature;
  if (!tc.settings.hideWithControls) return;

  if (isOnYouTube()) {
    videoController.setupYouTubeAutoHide(wrapper);
  } else {
    videoController.setupGenericAutoHide(wrapper);
  }
}

function registerControllerMount(videoController, mount) {
  if (!videoController || !mount) return;
  var controllers = vscControllersByMount.get(mount);
  if (!controllers) {
    controllers = new Set();
    vscControllersByMount.set(mount, controllers);
  }
  controllers.add(videoController);
}

function unregisterControllerMount(videoController, mount) {
  if (!videoController || !mount) return;
  var controllers = vscControllersByMount.get(mount);
  if (!controllers) return;
  controllers.delete(videoController);
  if (controllers.size === 0) vscControllersByMount.delete(mount);
}

function attachSharedViewportScrollTracking(win) {
  if (!win || win.vscViewportScrollTrackingAttached) return;
  win.vscViewportScrollEpoch = getViewportScrollEpoch(win);
  win.addEventListener(
    "scroll",
    function() {
      win.vscViewportScrollEpoch = getViewportScrollEpoch(win) + 1;
    },
    { capture: true, passive: true }
  );
  win.vscViewportScrollTrackingAttached = true;
}

// Only fullscreen/top-layer controllers need the multi-pass settle on resize;
// in-page hosts are kept in shape by their ResizeObserver.
function controllerNeedsFullscreenSettle(controller) {
  var wrapper = controller.div;
  if (!wrapper) return false;
  if (getFullscreenElement(controller.video.ownerDocument)) return true;
  return Boolean(
    wrapper.classList.contains("vsc-fullscreen-popover") ||
      isControllerPopoverOpen(wrapper) ||
      (controller.controllerHostMount &&
        controller.normalControllerMount &&
        controller.controllerHostMount !== controller.normalControllerMount)
  );
}

function attachSharedControllerResizeListener(win) {
  if (!win || win.vscControllerResizeListenerAttached) return;
  var resizeTimer = null;
  var settleAfterResize = function() {
    resizeTimer = null;
    tc.mediaElements.forEach(function(media) {
      var controller = media && media.vsc;
      if (!controller) return;
      if (controllerNeedsFullscreenSettle(controller)) {
        scheduleControllerFullscreenSettle(controller);
      } else if (controller.controllerHostResetGeometry) {
        controller.controllerHostResetGeometry();
      }
    });
  };
  win.addEventListener(
    "resize",
    function() {
      // A drag-resize fires every frame; act once it pauses.
      if (resizeTimer !== null) win.clearTimeout(resizeTimer);
      resizeTimer = win.setTimeout(settleAfterResize, 150);
    },
    { passive: true }
  );
  win.vscControllerResizeListenerAttached = true;
}

function setupControllerHostTracking(videoController, wrapper, mount) {
  if (!videoController || !wrapper || !mount) return;

  var doc = videoController.video.ownerDocument;
  var win = doc.defaultView || window;
  var geometryMount = getControllerGeometryMount(mount);
  if (!geometryMount || !geometryMount.style) return;
  // Firefox's standalone media body can be 0px tall. Making it positioned
  // replaces the viewport containing block of its absolutely positioned video
  // and collapses playback. Anchor our own host to the viewport instead.
  var nativeMediaDocument = isNativeMediaDocument(doc);
  wrapper.classList.toggle("vsc-media-document", nativeMediaDocument);
  var frameId = null;
  var geometryRetryTimer = null;
  var geometryRetryAttempts = 0;
  var maxGeometryRetryAttempts = 12;
  var update = function() {
    frameId = null;
    positionControllerHost(wrapper, videoController.video, mount);

    // Content scripts run at document_start, so a connected player can still
    // report a 0x0 rect while its stylesheet, route, or custom element is
    // settling. ResizeObserver normally repairs this, but it is not guaranteed
    // to exist (and some players only change ancestor layout). Keep a bounded
    // fallback alive long enough for those players instead of leaving the
    // inline display:none geometry guard stuck forever.
    if (
      wrapper.classList.contains("vsc-geometry-hidden") &&
      wrapper.isConnected &&
      videoController.video.isConnected &&
      geometryRetryAttempts < maxGeometryRetryAttempts
    ) {
      geometryRetryAttempts += 1;
      if (geometryRetryTimer === null) {
        geometryRetryTimer = win.setTimeout(function() {
          geometryRetryTimer = null;
          schedule();
        }, Math.min(500, 25 * geometryRetryAttempts));
      }
    } else if (!wrapper.classList.contains("vsc-geometry-hidden")) {
      geometryRetryAttempts = 0;
      if (geometryRetryTimer !== null) {
        win.clearTimeout(geometryRetryTimer);
        geometryRetryTimer = null;
      }
    }
  };
  var schedule = function() {
    if (frameId !== null) return;
    frameId = win.requestAnimationFrame(update);
  };

  if (
    !nativeMediaDocument &&
    !isDocumentLevelMount(geometryMount) &&
    win.getComputedStyle(geometryMount).position === "static" &&
    !getSharedOutOfFlowContainingBlock(videoController.video, geometryMount, wrapper)
  ) {
    geometryMount.dataset.vscPositionOwner = "true";
    geometryMount.dataset.vscOriginalPosition =
      geometryMount.style.getPropertyValue("position");
    geometryMount.dataset.vscOriginalPositionPriority =
      geometryMount.style.getPropertyPriority("position");
    geometryMount.dataset.vscAppliedPosition = "relative";
    geometryMount.style.setProperty("position", "relative");
  }

  if (
    !nativeMediaDocument &&
    !isDocumentLevelMount(geometryMount) &&
    !createsControllerStackingContext(geometryMount)
  ) {
    geometryMount.dataset.vscIsolationOwner = "true";
    geometryMount.dataset.vscOriginalIsolation =
      geometryMount.style.getPropertyValue("isolation");
    geometryMount.dataset.vscOriginalIsolationPriority =
      geometryMount.style.getPropertyPriority("isolation");
    geometryMount.dataset.vscAppliedIsolation = "isolate";
    geometryMount.style.setProperty("isolation", "isolate");
  }

  var resizeObserver = null;
  if (typeof win.ResizeObserver === "function") {
    resizeObserver = new win.ResizeObserver(schedule);
    resizeObserver.observe(videoController.video);
    resizeObserver.observe(geometryMount);
  }

  var mediaGeometryEvents = ["loadedmetadata", "play", "playing"];
  mediaGeometryEvents.forEach(function(eventName) {
    videoController.video.addEventListener(eventName, schedule, {
      passive: true
    });
  });
  attachSharedViewportScrollTracking(win);
  attachSharedControllerResizeListener(win);
  geometryMount.addEventListener("scroll", schedule, { passive: true });
  update();

  videoController.controllerHostMount = mount;
  registerControllerMount(videoController, mount);
  videoController.controllerHostSchedule = schedule;
  var resetGeometry = function() {
    geometryRetryAttempts = 0;
    if (geometryRetryTimer !== null) win.clearTimeout(geometryRetryTimer);
    geometryRetryTimer = null;
    schedule();
  };
  videoController.controllerHostResetGeometry = resetGeometry;
  videoController.controllerHostCleanup = function(forceRestore) {
    unregisterControllerMount(videoController, mount);
    if (resizeObserver) resizeObserver.disconnect();
    if (frameId !== null) win.cancelAnimationFrame(frameId);
    if (geometryRetryTimer !== null) win.clearTimeout(geometryRetryTimer);
    mediaGeometryEvents.forEach(function(eventName) {
      videoController.video.removeEventListener(eventName, schedule);
    });
    geometryMount.removeEventListener("scroll", schedule);
    if (videoController.controllerHostSchedule === schedule) {
      videoController.controllerHostSchedule = null;
      videoController.controllerHostResetGeometry = null;
    }
    var hasOtherController = false;
    try {
      hasOtherController = Array.from(
        mount.querySelectorAll(".vsc-controller")
      ).some(function(controllerHost) {
        return (
          controllerHost !== wrapper &&
          isSpeederControllerHost(controllerHost)
        );
      });
    } catch (e) {}
    if (
      geometryMount.dataset.vscPositionOwner === "true" &&
      !hasOtherController &&
      (forceRestore === true || !wrapper.isConnected)
    ) {
      if (
        geometryMount.style.getPropertyValue("position") ===
          geometryMount.dataset.vscAppliedPosition &&
        geometryMount.style.getPropertyPriority("position") === ""
      ) {
        if (geometryMount.dataset.vscOriginalPosition) {
          geometryMount.style.setProperty(
            "position",
            geometryMount.dataset.vscOriginalPosition,
            geometryMount.dataset.vscOriginalPositionPriority || ""
          );
        } else {
          geometryMount.style.removeProperty("position");
        }
      }
      delete geometryMount.dataset.vscPositionOwner;
      delete geometryMount.dataset.vscOriginalPosition;
      delete geometryMount.dataset.vscOriginalPositionPriority;
      delete geometryMount.dataset.vscAppliedPosition;
    }
    if (
      geometryMount.dataset.vscIsolationOwner === "true" &&
      !hasOtherController &&
      (forceRestore === true || !wrapper.isConnected)
    ) {
      if (
        geometryMount.style.getPropertyValue("isolation") ===
          geometryMount.dataset.vscAppliedIsolation &&
        geometryMount.style.getPropertyPriority("isolation") === ""
      ) {
        if (geometryMount.dataset.vscOriginalIsolation) {
          geometryMount.style.setProperty(
            "isolation",
            geometryMount.dataset.vscOriginalIsolation,
            geometryMount.dataset.vscOriginalIsolationPriority || ""
          );
        } else {
          geometryMount.style.removeProperty("isolation");
        }
      }
      delete geometryMount.dataset.vscIsolationOwner;
      delete geometryMount.dataset.vscOriginalIsolation;
      delete geometryMount.dataset.vscOriginalIsolationPriority;
      delete geometryMount.dataset.vscAppliedIsolation;
    }
  };

  configureControllerAutoHide(videoController, wrapper, true);
}

function remountControllerHost(videoController, mount) {
  if (
    !videoController ||
    !videoController.div ||
    !mount ||
    !(mount.isConnected || (isShadowRootNode(mount) && mount.host.isConnected))
  ) {
    return false;
  }

  if (
    mount === videoController.controllerHostMount &&
    videoController.div.isConnected &&
    videoController.div.parentNode === mount
  ) {
    // Keep controller hosts after page-owned overlays, but do not make multiple
    // Speeder controllers in one mount endlessly append past one another.
    var followingSibling = videoController.div.nextSibling;
    var hasPageOwnedFollowingSibling = false;
    while (followingSibling) {
      if (
        followingSibling.nodeType === Node.ELEMENT_NODE &&
        !isSpeederControllerHost(followingSibling)
      ) {
        hasPageOwnedFollowingSibling = true;
        break;
      }
      followingSibling = followingSibling.nextSibling;
    }
    if (hasPageOwnedFollowingSibling) {
      mount.appendChild(videoController.div);
      return true;
    }
    if (typeof videoController.controllerHostSchedule === "function") {
      videoController.controllerHostSchedule();
    } else {
      positionControllerHost(
        videoController.div,
        videoController.video,
        mount
      );
    }
    return false;
  }

  if (videoController.controllerHostCleanup) {
    videoController.controllerHostCleanup(true);
    videoController.controllerHostCleanup = null;
  }

  mount.appendChild(videoController.div);
  setupControllerHostTracking(videoController, videoController.div, mount);
  return true;
}

function disableDirectFullscreenPopover(videoController) {
  if (!videoController || !videoController.div) return;
  var wrapper = videoController.div;
  if (
    !wrapper.vscFullscreenPopoverOpen &&
    !wrapper.classList.contains("vsc-fullscreen-popover")
  ) {
    return;
  }
  if (typeof wrapper.hidePopover === "function") {
    try {
      wrapper.hidePopover();
    } catch (_error) {}
  }
  wrapper.vscFullscreenPopoverOpen = false;
  wrapper.classList.remove("vsc-fullscreen-popover");
  wrapper.removeAttribute("popover");
}

function isControllerPopoverOpen(wrapper) {
  if (!wrapper) return false;
  try {
    wrapper.vscFullscreenPopoverOpen = wrapper.matches(":popover-open");
  } catch (_error) {}
  return wrapper.vscFullscreenPopoverOpen === true;
}

function enableDirectFullscreenPopover(videoController) {
  if (!videoController || !videoController.video || !videoController.div) {
    return false;
  }
  var wrapper = videoController.div;
  if (typeof wrapper.showPopover !== "function") return false;
  if (!videoController.fullscreenPopoverToggle) {
    videoController.fullscreenPopoverToggle = function(event) {
      if (event.newState) wrapper.vscFullscreenPopoverOpen = event.newState === "open";
      if (!isControllerPopoverOpen(wrapper) &&
          wrapper.classList.contains("vsc-fullscreen-popover") &&
          getFullscreenElement(videoController.video.ownerDocument) === videoController.video) {
        scheduleControllerFullscreenSettle(videoController);
      }
    };
    wrapper.addEventListener("toggle", videoController.fullscreenPopoverToggle);
  }

  var normalMount = videoController.normalControllerMount;
  var normalMountIsConnected = Boolean(
    normalMount &&
      (normalMount.isConnected ||
        (isShadowRootNode(normalMount) && normalMount.host.isConnected))
  );
  if (!normalMountIsConnected) {
    normalMount = getControllerMount(videoController.video);
    setNormalControllerMount(videoController, normalMount);
  }
  if (!normalMount) return false;
  if (wrapper.parentNode !== normalMount) {
    remountControllerHost(videoController, normalMount);
  }

  wrapper.setAttribute("popover", "manual");
  wrapper.classList.add("vsc-fullscreen-popover");
  if (!isControllerPopoverOpen(wrapper)) {
    try {
      wrapper.showPopover();
      wrapper.vscFullscreenPopoverOpen = true;
    } catch (_error) {
      wrapper.classList.remove("vsc-fullscreen-popover");
      wrapper.removeAttribute("popover");
      return false;
    }
  }
  positionControllerHost(wrapper, videoController.video, normalMount);
  return true;
}

function syncControllerFullscreenMount(videoController) {
  if (!videoController || !videoController.video || !videoController.div) {
    return false;
  }

  var video = videoController.video;
  var doc = video.ownerDocument;
  var fullscreenElement = getFullscreenElement(doc);
  var targetMount = videoController.normalControllerMount;
  var normalGeometryMount = getControllerGeometryMount(targetMount);
  if (
    !normalGeometryMount ||
    !normalGeometryMount.isConnected ||
    (videoController.normalMountContainedMedia === true &&
      !isComposedDescendant(video, normalGeometryMount))
  ) {
    targetMount = getControllerMount(video);
    setNormalControllerMount(videoController, targetMount);
    normalGeometryMount = getControllerGeometryMount(targetMount);
  }
  var ownsFullscreen = Boolean(
    fullscreenElement &&
      (fullscreenElement === video ||
        isComposedDescendant(video, fullscreenElement))
  );
  var normalMountIsAlreadyFullscreenVisible = Boolean(
    fullscreenElement &&
      fullscreenElement !== video &&
      normalGeometryMount &&
      isComposedDescendant(normalGeometryMount, fullscreenElement)
  );

  if (ownsFullscreen && !normalMountIsAlreadyFullscreenVisible) {
    targetMount = getControllerMount(video, fullscreenElement);
  }

  if (!targetMount) return false;

  if (fullscreenElement === video) {
    // A replaced <video> cannot paint author children, so direct-media
    // fullscreen is the only case that needs a separate top-layer popover.
    if (enableDirectFullscreenPopover(videoController)) return true;
  } else {
    disableDirectFullscreenPopover(videoController);
  }

  return remountControllerHost(videoController, targetMount);
}

function defineVideoController() {
  tc.videoController = function(target, parent) {
    if (target.vsc) return target.vsc;
    tc.mediaElements.push(target);
    target.vsc = this;
    this.video = target;
    this.parent = target.parentElement || parent;
    this.nudgeAnimationId = null;
    this.restoreSpeedTimer = null;
    this.pendingRateChange = null;
    this.speedRestoreUntil = 0;
    this.speedVerificationTimer = null;
    this.speedVerificationTarget = null;
    this.speedVerificationAttempts = 0;
    this.subtitleNudgeEnabledOverride = null;
    this.suppressedRateChangeCount = 0;
    this.suppressedRateChangeUntil = 0;
    this.visibilityResumeHandler = null;
    this.dragCleanup = null;
    this.lifecycleReconcileFrame = null;
    this.resetToggleArmed = false;
    this.resetButtonEl = null;
    this.controllerLocation = normalizeControllerLocation(
      tc.settings.controllerLocation
    );
    // The effective location setting this controller was last anchored from.
    // P-cycling and dragging diverge from it on purpose; see
    // refreshAllControllerGeometry.
    this.anchoredLocationSetting = this.controllerLocation;
    this.structureSignature = getControllerStructureSignature();
    attachFullscreenListeners(target.ownerDocument);

    log(`Creating video controller for ${target.tagName} with src: ${target.src || target.currentSrc || "none"}`, 4);

    let storedSpeed = sanitizeSpeed(resolveTargetSpeed(target), 1.0);
    this.targetSpeed = storedSpeed;
    this.targetSpeedSourceKey = getVideoSourceKey(target);
    this.targetSpeedOrigin =
      tc.settings.rememberSpeed || tc.settings.forceLastSavedSpeed
        ? "policy"
        : "initial";
    this.mediaSourceKey = getVideoSourceKey(target);

    log("Explicitly setting playbackRate to: " + storedSpeed, 5);
    try {
      target.playbackRate = storedSpeed;
    } catch (error) {
      log(`Unable to set initial playbackRate: ${error.message}`, 3);
    }

    this.div = this.initializeControls();

    if (!this.div) {
      log("ERROR: Failed to create controller div!", 2);
      return;
    }
    // a controller can be attached after the video has already started
    syncFrameSteppingOnVideo(target);

    log(`Controller created and attached to DOM. Hidden: ${this.div.classList.contains("vsc-hidden")}`, 4);

    var mediaEventAction = function(event) {
      this.lastActivityAt = Date.now();
      if (frameStepper && event.target.nodeName === "VIDEO") {
        if (event.type === "loadstart" || event.type === "emptied") {
          frameStepper.reset(event.target);
        } else if (event.type === "pause" || event.type === "ended") {
          frameStepper.stop(event.target);
        } else if (["play", "playing", "loadeddata", "canplay"].includes(event.type)) {
          syncFrameSteppingOnVideo(event.target);
        }
      }
      if (event.type === "emptied") {
        var sourceAvailable = hasUsableMediaSource(event.target);
        if (this.div) {
          this.div.classList.toggle("vsc-nosource", !sourceAvailable);
        }
        this.stopSubtitleNudge();
        if (!sourceAvailable) {
          this.mediaSourceKey = "unknown_src";
          this.targetSpeedSourceKey = "unknown_src";
          return;
        }
        applySourceTransitionPolicy(event.target, true);
      }

      if (event.type === "loadstart") {
        if (this.div) {
          this.div.classList.toggle(
            "vsc-nosource",
            !hasUsableMediaSource(event.target)
          );
        }
        if (hasUsableMediaSource(event.target)) {
          applySourceTransitionPolicy(event.target, true);
        }
      }

      if (
        event.type === "loadedmetadata" ||
        event.type === "loadeddata" ||
        event.type === "canplay"
      ) {
        if (this.div) this.div.classList.remove("vsc-nosource");
        applySourceTransitionPolicy(event.target, false);
      }

      if (event.type === "play") {
        applySourceTransitionPolicy(event.target, false);
        extendSpeedRestoreWindow(event.target);

        var playSpeed = sanitizeSpeed(resolveTargetSpeed(event.target), 1.0);
        if (Math.abs(event.target.playbackRate - playSpeed) > 0.01) {
          log("Play event: setting playbackRate to: " + playSpeed, 4);
          setSpeed(event.target, playSpeed, false, false);
        } else if (playSpeed === 1.0 || event.target.paused) {
          this.stopSubtitleNudge();
        } else {
          this.startSubtitleNudge();
        }
      } else if (event.type === "pause") {
        extendSpeedRestoreWindow(event.target);
        this.stopSubtitleNudge();
      } else if (event.type === "seeking") {
        extendSpeedRestoreWindow(event.target);
      } else if (event.type === "ended") {
        this.speedRestoreUntil = 0;
        this.stopSubtitleNudge();
      } else if (event.type === "seeked") {
        extendSpeedRestoreWindow(event.target);
        var expectedSpeed = sanitizeSpeed(resolveTargetSpeed(event.target), 1.0);
        var currentSpeed = event.target.playbackRate;

        if (
          Math.abs(currentSpeed - expectedSpeed) > 0.01
        ) {
          log(
            `Seeked: speed changed from ${expectedSpeed} to ${currentSpeed}, restoring`,
            4
          );
          setSpeed(event.target, expectedSpeed, false, false);
        }

      }
    };

    target.addEventListener(
      "loadstart",
      (this.handleLoadStart = mediaEventAction.bind(this))
    );
    target.addEventListener(
      "emptied",
      (this.handleEmptied = mediaEventAction.bind(this))
    );
    target.addEventListener(
      "loadedmetadata",
      (this.handleLoadedMetadata = mediaEventAction.bind(this))
    );
    target.addEventListener(
      "loadeddata",
      (this.handleLoadedData = mediaEventAction.bind(this))
    );
    target.addEventListener(
      "canplay",
      (this.handleCanPlay = mediaEventAction.bind(this))
    );
    target.addEventListener(
      "play",
      (this.handlePlay = mediaEventAction.bind(this))
    );
    target.addEventListener(
      "playing",
      (this.handlePlaying = mediaEventAction.bind(this))
    );
    target.addEventListener(
      "pause",
      (this.handlePause = mediaEventAction.bind(this))
    );
    target.addEventListener(
      "seeking",
      (this.handleSeeking = mediaEventAction.bind(this))
    );
    target.addEventListener(
      "ended",
      (this.handleEnded = mediaEventAction.bind(this))
    );
    target.addEventListener(
      "seeked",
      (this.handleSeek = mediaEventAction.bind(this))
    );

    var srcObserver = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        if (isMediaSourceAttributeMutation(mutation, this.video)) {
          log("mutation of A/V element", 5);
          if (frameStepper) frameStepper.reset(this.video);
          if (this.div) {
            this.stopSubtitleNudge();
            var sourceAvailable = hasUsableMediaSource(this.video);
            this.div.classList.toggle("vsc-nosource", !sourceAvailable);
            if (!sourceAvailable) {
              this.mediaSourceKey = "unknown_src";
              this.targetSpeedSourceKey = "unknown_src";
            } else {
              applySourceTransitionPolicy(
                this.video,
                mutation.target === this.video
              );
              if (!this.video.paused) this.startSubtitleNudge();
            }
            updateSubtitleNudgeIndicator(this.video);
          }
        }
      });
    });
    this.srcObserver = srcObserver;
    srcObserver.observe(target, {
      attributes: true,
      subtree: true,
      attributeFilter: ["src"]
    });
    if (!target.paused && target.playbackRate !== 1.0)
      this.startSubtitleNudge();
  };

  tc.videoController.prototype.remove = function() {
    cleanupControllerFullscreenSettle(this);
    if (this.fullscreenPopoverToggle && this.div) {
      this.div.removeEventListener("toggle", this.fullscreenPopoverToggle);
      this.fullscreenPopoverToggle = null;
    }
    this.stopSubtitleNudge();
    if (frameStepper) frameStepper.dispose(this.video);
    disableDirectFullscreenPopover(this);
    if (this.lifecycleReconcileFrame !== null) {
      var lifecycleWindow =
        this.video && this.video.ownerDocument
          ? this.video.ownerDocument.defaultView || window
          : window;
      lifecycleWindow.cancelAnimationFrame(this.lifecycleReconcileFrame);
      this.lifecycleReconcileFrame = null;
    }
    if (this.dragCleanup) {
      this.dragCleanup();
      this.dragCleanup = null;
    }
    if (
      this.visibilityResumeHandler &&
      this.video &&
      this.video.ownerDocument
    ) {
      this.video.ownerDocument.removeEventListener(
        "visibilitychange",
        this.visibilityResumeHandler,
        true
      );
      this.visibilityResumeHandler = null;
    }
    if (this.youTubeAutoHideObserver) {
      this.youTubeAutoHideObserver.disconnect();
      this.youTubeAutoHideObserver = null;
    }
    if (this.youTubeAutoHideCleanup) {
      this.youTubeAutoHideCleanup();
      this.youTubeAutoHideCleanup = null;
    }
    if (this.genericAutoHideCleanup) {
      this.genericAutoHideCleanup();
      this.genericAutoHideCleanup = null;
    }
    if (this.div) {
      if (this.div.showTimeOut !== undefined) {
        clearTimeout(this.div.showTimeOut);
        this.div.showTimeOut = undefined;
      }
      if (this.div.blinkTimeOut !== undefined) {
        clearTimeout(this.div.blinkTimeOut);
        this.div.blinkTimeOut = undefined;
      }
      var nudgeFlashIndicator = this.nudgeFlashIndicator;
      if (nudgeFlashIndicator && nudgeFlashIndicator._flashTimer) {
        clearTimeout(nudgeFlashIndicator._flashTimer);
        nudgeFlashIndicator._flashTimer = null;
      }
      this.div.remove();
    }
    if (this.controllerHostCleanup) {
      this.controllerHostCleanup();
      this.controllerHostCleanup = null;
    }
    if (this.restoreSpeedTimer) clearTimeout(this.restoreSpeedTimer);
    clearSpeedVerification(this);
    if (this.video) {
      this.video.removeEventListener("loadstart", this.handleLoadStart);
      this.video.removeEventListener("emptied", this.handleEmptied);
      this.video.removeEventListener("loadedmetadata", this.handleLoadedMetadata);
      this.video.removeEventListener("loadeddata", this.handleLoadedData);
      this.video.removeEventListener("canplay", this.handleCanPlay);
      this.video.removeEventListener("play", this.handlePlay);
      this.video.removeEventListener("playing", this.handlePlaying);
      this.video.removeEventListener("pause", this.handlePause);
      this.video.removeEventListener("seeking", this.handleSeeking);
      this.video.removeEventListener("ended", this.handleEnded);
      this.video.removeEventListener("seeked", this.handleSeek);
      delete this.video.vsc;
    }
    if (this.srcObserver) this.srcObserver.disconnect();
    let idx = tc.mediaElements.indexOf(this.video);
    if (idx != -1) tc.mediaElements.splice(idx, 1);
  };

  tc.videoController.prototype.startSubtitleNudge = function() {
    if (
      !isSubtitleNudgeSupported(this.video) ||
      !isSubtitleNudgeEnabledForVideo(this.video) ||
      this.nudgeAnimationId !== null ||
      !this.video ||
      this.video.paused ||
      this.video.playbackRate === 1.0
    ) {
      return;
    }

    // Store the target speed so we can always revert to it
    this.targetSpeed = this.video.playbackRate;

    const performNudge = () => {
      // Check if we should stop
      if (!this.video || this.video.paused || this.video.playbackRate === 1.0) {
        this.stopSubtitleNudge();
        return;
      }

      // CRITICAL: Don't nudge if tab is hidden - prevents speed drift
      if (document.hidden) {
        if (!this.visibilityResumeHandler && this.video && this.video.ownerDocument) {
          this.visibilityResumeHandler = () => {
            if (this.video.ownerDocument.hidden) return;
            this.video.ownerDocument.removeEventListener(
              "visibilitychange",
              this.visibilityResumeHandler,
              true
            );
            this.visibilityResumeHandler = null;
            this.startSubtitleNudge();
          };
          this.video.ownerDocument.addEventListener(
            "visibilitychange",
            this.visibilityResumeHandler,
            true
          );
        }
        this.nudgeAnimationId = null;
        return;
      }

      // Both the nudge and its revert fire async ratechange events; the
      // suppression counter keeps them from being treated as external changes.
      suppressNextNudgeRateChanges(this, 2);

      // Cache values to avoid repeated property access
      const targetSpeed = this.targetSpeed;
      const nudgeAmount = Math.min(
        0.1,
        Math.max(0.000001, Number(tc.settings.subtitleNudgeAmount) || 0.001)
      );

      // Apply nudge from the stored target speed (not current rate)
      try {
        this.video.playbackRate = targetSpeed + nudgeAmount;
      } catch (error) {
        this.suppressedRateChangeCount = 0;
        this.stopSubtitleNudge();
        log(`Subtitle nudge failed: ${error.message}`, 3);
        return;
      }

      // Revert synchronously after a microtask to ensure it happens immediately
      Promise.resolve().then(() => {
        try {
          if (this.video && targetSpeed) {
            this.video.playbackRate = targetSpeed;
          }
        } catch (error) {
          this.suppressedRateChangeCount = 0;
          this.stopSubtitleNudge();
          log(`Subtitle nudge restore failed: ${error.message}`, 3);
        }
      });

      // Schedule next nudge
      this.nudgeAnimationId = setTimeout(performNudge, tc.settings.subtitleNudgeInterval);
    };

    // Start the first nudge
    this.nudgeAnimationId = setTimeout(performNudge, tc.settings.subtitleNudgeInterval);
    log(`Nudge: Starting with interval ${tc.settings.subtitleNudgeInterval}ms.`, 5);
  };

  tc.videoController.prototype.stopSubtitleNudge = function() {
    if (this.nudgeAnimationId !== null) {
      clearTimeout(this.nudgeAnimationId);
      this.nudgeAnimationId = null;
      log(`Nudge: Stopping.`, 5);
    }
    if (this.visibilityResumeHandler && this.video && this.video.ownerDocument) {
      this.video.ownerDocument.removeEventListener(
        "visibilitychange",
        this.visibilityResumeHandler,
        true
      );
      this.visibilityResumeHandler = null;
    }
    // Clear the animation state, but PRESERVE targetSpeed so getDesiredSpeed
    // doesn't lose the user's intended speed if the site hijacks it.
  };

  tc.videoController.prototype.setupYouTubeAutoHide = function(wrapper) {
    if (!wrapper || !isOnYouTube()) return;

    const video = this.video;
    const ytPlayer = video.closest(".html5-video-player");
    if (!ytPlayer) {
      log("YouTube player not found for auto-hide setup", 4);
      return;
    }

    const syncControllerVisibility = () => {
      // YouTube adds ytp-autohide class to the player when controls should be hidden
      // We mirror this class state to enable CSS-based hiding
      // The vsc-hidden class (from V key) takes precedence via CSS specificity
      if (
        ytPlayer.classList.contains("ytp-autohide") &&
        !this.controllerInteractionActive
      ) {
        wrapper.classList.add("ytp-autohide");

        // Preserve an active pointer reveal or shortcut-forced reveal. The
        // ytp-autohide class remains in place, so CSS hides the host as soon as
        // vsc-show's bounded timer expires.
        if (
          !wrapper.classList.contains("vsc-forced-show") &&
          !wrapper.classList.contains("vsc-show")
        ) {
          wrapper.classList.remove("vsc-show");
          if (wrapper.showTimeOut) {
            clearTimeout(wrapper.showTimeOut);
            wrapper.showTimeOut = undefined;
          }
        }

        log("YouTube controls hidden, hiding controller", 5);
      } else {
        wrapper.classList.remove("ytp-autohide");
        log("YouTube controls visible, showing controller", 5);
      }
    };
    this.youTubeAutoHidePlayer = ytPlayer;
    this.syncYouTubeAutoHide = syncControllerVisibility;

    // Initial sync
    syncControllerVisibility();

    // Observe YouTube player class changes
    this.youTubeAutoHideObserver = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        if (mutation.type === "attributes" && mutation.attributeName === "class") {
          syncControllerVisibility();
        }
      });
    });

    this.youTubeAutoHideObserver.observe(ytPlayer, {
      attributes: true,
      attributeFilter: ["class"]
    });

    log("YouTube auto-hide observer setup complete", 4);

    // Also reveal on hover/activity independently of YouTube's own controls
    // for immediate responsiveness, UNLESS Speeder is actually toggled hidden (vsc-hidden)
    const resetTimer = () => {
      showController(wrapper, tc.settings.hideWithControlsTimer * 1000);
    };

    const handleControllerInteractionChange = (active) => {
      if (active) {
        wrapper.classList.remove("ytp-autohide");
        showController(wrapper, tc.settings.hideWithControlsTimer * 1000);
      } else {
        syncControllerVisibility();
      }
    };
    this.controllerInteractionChanged = handleControllerInteractionChange;

    const activityEvents = ["mousemove", "mousedown", "touchstart"];
    activityEvents.forEach((type) => {
      video.addEventListener(type, resetTimer, { passive: true });
      wrapper.addEventListener(type, resetTimer, { passive: true });
      ytPlayer.addEventListener(type, resetTimer, { passive: true });
    });

    // Store a cleanup function
    this.youTubeAutoHideCleanup = () => {
      activityEvents.forEach((type) => {
        video.removeEventListener(type, resetTimer);
        wrapper.removeEventListener(type, resetTimer);
        ytPlayer.removeEventListener(type, resetTimer);
      });
      if (this.controllerInteractionChanged === handleControllerInteractionChange) {
        this.controllerInteractionChanged = null;
      }
    };
  };

  tc.videoController.prototype.setupGenericAutoHide = function(wrapper) {
    if (!wrapper) return;

    const video = this.video;
    let timer = null;

    const resetTimer = () => {
      wrapper.classList.remove("vsc-idle-hidden");
      showController(wrapper, tc.settings.hideWithControlsTimer * 1000);
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => {
        timer = null;
        if (this.controllerInteractionActive) return;
        wrapper.classList.add("vsc-idle-hidden");
        log("Generic hide: controller hidden due to inactivity", 5);
      }, tc.settings.hideWithControlsTimer * 1000);
    };

    const handleControllerInteractionChange = (active) => {
      if (active) {
        wrapper.classList.remove("vsc-idle-hidden");
        showController(wrapper, tc.settings.hideWithControlsTimer * 1000);
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      } else {
        resetTimer();
      }
    };
    this.controllerInteractionChanged = handleControllerInteractionChange;

    // Initial show/timer
    resetTimer();

    // Players dispatch activity at different layers, so observe the media,
    // aligned controller host, and player mount.
    const activityEvents = ["mousemove", "mousedown", "keydown", "touchstart"];
    const parentEl =
      getControllerGeometryMount(this.controllerHostMount) ||
      video.parentElement;
    activityEvents.forEach((type) => {
      video.addEventListener(type, resetTimer, { passive: true });
      wrapper.addEventListener(type, resetTimer, { passive: true });
      if (parentEl) {
        parentEl.addEventListener(type, resetTimer, { passive: true });
      }
    });

    // Also reset timer on play/pause events to ensure sync when player state changes
    video.addEventListener("play", resetTimer, { passive: true });
    video.addEventListener("pause", resetTimer, { passive: true });

    // Store a cleanup function
    this.genericAutoHideCleanup = () => {
      if (timer) clearTimeout(timer);
      activityEvents.forEach((type) => {
        video.removeEventListener(type, resetTimer);
        wrapper.removeEventListener(type, resetTimer);
        if (parentEl) {
          parentEl.removeEventListener(type, resetTimer);
        }
      });
      video.removeEventListener("play", resetTimer);
      video.removeEventListener("pause", resetTimer);
      if (this.controllerInteractionChanged === handleControllerInteractionChange) {
        this.controllerInteractionChanged = null;
      }
    };

    log(`Generic auto-hide setup complete with ${tc.settings.hideWithControlsTimer}s timer`, 4);
  };

  tc.videoController.prototype.initializeControls = function() {
    const doc = this.video.ownerDocument;
    const speed = this.video.playbackRate.toFixed(2);
    var wrapper = doc.createElement("div");
    wrapper.classList.add("vsc-controller");
    wrapper.vscControllerHost = true;
    // Keep the host out of player layout while its shadow stylesheet loads.
    wrapper.style.position = "absolute";
    wrapper.style.pointerEvents = "none";
    if (!hasUsableMediaSource(this.video))
      wrapper.classList.add("vsc-nosource");
    if (tc.settings.startHidden) wrapper.classList.add("vsc-hidden");
    // z-index is handled by the base .vsc-controller CSS rule (2147483647).
    // Normal mounts stay in the player stacking context; direct-video
    // fullscreen uses a popover in the browser top layer.
    var shadow = wrapper.attachShadow({ mode: "open" });
    shadow.appendChild(createControllerShadowStyle(doc));

    var controller = doc.createElement("div");
    controller.id = "controller";
    controller.style.opacity = String(tc.settings.controllerOpacity);
    this.controllerLocation = applyControllerLocationToElement(
      controller,
      this.controllerLocation
    );

    var dragHandle = doc.createElement("span");
    dragHandle.dataset.action = "drag";
    dragHandle.className = "draggable";
    dragHandle.textContent = speed;

    var controls = doc.createElement("span");
    controls.id = "controls";

    var buttonConfig = Array.isArray(tc.settings.controllerButtons)
      ? tc.settings.controllerButtons
      : getSharedDefault("controllerButtons", []);

    var subtitleNudgeIndicator = null;

    buttonConfig.forEach(function(btnId) {
      if (btnId === "nudge") {
        subtitleNudgeIndicator = createControllerButton(
          doc,
          btnId,
          controllerButtonDefs.nudge.label,
          controllerButtonDefs.nudge.className
        );
        subtitleNudgeIndicator.id = "nudge-indicator";
        subtitleNudgeIndicator.setAttribute("aria-live", "polite");
        controls.appendChild(subtitleNudgeIndicator);
      } else {
        var def = controllerButtonDefs[btnId];
        if (def) {
          controls.appendChild(
            createControllerButton(doc, btnId, def.label, def.className)
          );
        }
      }
    });

    var nudgeFlashIndicator = doc.createElement("span");
    nudgeFlashIndicator.id = "nudge-flash-indicator";
    nudgeFlashIndicator.setAttribute("aria-hidden", "true");

    controller.appendChild(dragHandle);
    controller.appendChild(controls);
    /* Flash sits after #controls so it never inserts space between speed and buttons. */
    controller.appendChild(nudgeFlashIndicator);
    shadow.appendChild(controller);

    const setControllerInteractionActive = (active) => {
      this.controllerInteractionActive = active === true;
      controller.classList.toggle(
        "vsc-controls-hovered",
        this.controllerInteractionActive
      );
      wrapper.classList.toggle(
        "vsc-controls-hovered",
        this.controllerInteractionActive
      );
      if (typeof this.controllerInteractionChanged === "function") {
        this.controllerInteractionChanged(this.controllerInteractionActive);
      }
    };
    controller.addEventListener("pointerenter", () => {
      setControllerInteractionActive(true);
    });
    controller.addEventListener("pointerleave", () => {
      setControllerInteractionActive(false);
    });

    this.speedIndicator = dragHandle;
    this.subtitleNudgeIndicator = subtitleNudgeIndicator;
    this.nudgeFlashIndicator = nudgeFlashIndicator;
    this.resetButtonEl =
      shadow.querySelector("button[data-action=\"reset\"]") || null;
    this.resetToggleArmed = false;
    if (subtitleNudgeIndicator) {
      updateSubtitleNudgeIndicator(this.video);
    }

    function blurAfterPointerTap(target, e) {
      if (!target || typeof target.blur !== "function") return;
      var pt = e.pointerType;
      if (pt === "mouse" || pt === "touch" || (!pt && e.detail > 0)) {
        requestAnimationFrame(function() {
          target.blur();
        });
      }
    }

    dragHandle.addEventListener(
      "mousedown",
      (e) => {
        var dragAction = dragHandle.dataset.action;
        runAction(dragAction, getKeyBindings(dragAction, "value"), e);
        e.stopPropagation();
      },
      true
    );
    shadow.querySelectorAll("button").forEach((button) => {
      button.addEventListener(
        "click",
        (e) => {
          var action = button.dataset.action;
          runAction(action, getKeyBindings(action), e);
          blurAfterPointerTap(button, e);
          e.stopPropagation();
        },
        true
      );
    });
    controller.addEventListener("click", (e) => e.stopPropagation(), false);
    controller.addEventListener("mousedown", (e) => e.stopPropagation(), false);

    const parentEl =
      this.parent || this.video.parentElement || this.video.parentNode;
    var mountEl = getControllerMount(this.video) || parentEl;

    log(`Inserting controller: parentEl=${!!parentEl}`, 4);

    if (
      !mountEl ||
      !(mountEl.isConnected ||
        (isShadowRootNode(mountEl) && mountEl.host.isConnected))
    ) {
      log("No suitable parent found, appending to body", 4);
      doc.body.appendChild(wrapper);
      setNormalControllerMount(this, doc.body);
      setupControllerHostTracking(this, wrapper, doc.body);
      return wrapper;
    }

    // Use the same mount resolver as every later remount (lifecycle events,
    // fullscreen sync); a constructor-only site override would be undone by
    // the first media event anyway.
    try {
      mountEl.appendChild(wrapper);
      setNormalControllerMount(this, mountEl);
      setupControllerHostTracking(this, wrapper, mountEl);
      log("Controller successfully inserted into DOM", 4);
    } catch (error) {
      log(`Error inserting controller: ${error.message}`, 2);
      // Fallback to body insertion
      doc.body.appendChild(wrapper);
      setNormalControllerMount(this, doc.body);
      setupControllerHostTracking(this, wrapper, doc.body);
    }

    return wrapper;
  };
}

function applySiteRuleOverrides() {
  var currentUrl = location.href;
  var wasForceEnabled = tc.settings.forceLastSavedSpeed === true;
  var wasRememberEnabled = tc.settings.rememberSpeed === true;

  function finishSiteRuleApplication(result) {
    tc.siteRuleAppliedHref = currentUrl;
    isSpeederActiveForCurrentPage();
    // update frame-rate measurements after navigation or settings changes
    if (frameStepper) tc.mediaElements.forEach(syncFrameSteppingOnVideo);
    if (
      (wasForceEnabled && !tc.settings.forceLastSavedSpeed) ||
      (wasRememberEnabled && !tc.settings.rememberSpeed)
    ) {
      clearAllSpeedRestoreEnforcement();
    }
    return result;
  }

  resetSettingsFromSiteRuleBase();
  tc.activeSiteRule = null;

  if (!Array.isArray(tc.settings.siteRules) || tc.settings.siteRules.length === 0) {
    return finishSiteRuleApplication(false);
  }

  var matchedRule = siteRuleUtils.matchSiteRule(currentUrl, tc.settings.siteRules);

  if (!matchedRule) {
    return finishSiteRuleApplication(false);
  }

  tc.activeSiteRule = matchedRule;
  log(`Matched site rule: ${matchedRule.pattern}`, 4);

  // Check if extension should be enabled/disabled on this site
  if (siteRuleUtils.isSiteRuleDisabled(matchedRule)) {
    log(`Extension disabled for site: ${currentUrl}`, 4);
    return finishSiteRuleApplication(true);
  }

  // Override general settings with site-specific overrides
  const siteSettings = [
    "startHidden",
    "hideWithControls",
    "hideWithControlsTimer",
    "controllerLocation",
    "rememberSpeed",
    "forceLastSavedSpeed",
    "audioBoolean",
    "showAmbientLoopControls",
    "controllerOpacity",
    "controllerMarginTop",
    "controllerMarginBottom",
    "shortcutTargetMode",
    "enableSubtitleNudge",
    "subtitleNudgeEnabledByDefault",
    "subtitleNudgeInterval"
  ];

  siteSettings.forEach((key) => {
    if (matchedRule[key] !== undefined) {
      log(`Overriding ${key} for site: ${matchedRule[key]}`, 4);
      tc.settings[key] = matchedRule[key];
    }
  });

  [
    "controllerMarginTop",
    "controllerMarginBottom"
  ].forEach(function(key) {
    tc.settings[key] = normalizeControllerMarginPx(tc.settings[key], 0);
  });

  if (Array.isArray(matchedRule.controllerButtons)) {
    log(`Overriding controllerButtons for site`, 4);
    tc.settings.controllerButtons = matchedRule.controllerButtons;
  }

  // Override key bindings with site-specific shortcuts
  if (Array.isArray(matchedRule.shortcuts) && matchedRule.shortcuts.length > 0) {
    var overriddenActions = new Set();
    matchedRule.shortcuts.forEach((shortcut) => {
      overriddenActions.add(shortcut.action);
    });

    // Site shortcuts go first: the keydown handler takes the first match, so
    // on this site they win over a global binding that uses the same key.
    tc.settings.keyBindings = matchedRule.shortcuts
      .map((shortcut) => normalizeStoredBinding(shortcut))
      .filter(Boolean)
      .concat(
        tc.settings.keyBindings.filter(
          (binding) => !overriddenActions.has(binding.action)
        )
      );
  }

  return finishSiteRuleApplication(false);
}

function removeIneligibleMediaControllers() {
  // Settings or the route changed; re-measure player chrome on the next check.
  vscPlayerChromeVerdicts = new WeakMap();
  tc.mediaElements.slice().forEach(function(media) {
    if (!media) return;
    if (media.nodeName === "AUDIO" && !tc.settings.audioBoolean) {
      removeController(media);
      return;
    }
    if (isAmbientLoopMedia(media)) {
      removeController(media);
      vscDeferredMediaCandidates.add(media);
    }
  });
}

/** Apply current tc.settings controller layout/opacity to every attached controller (after site rules). */
function refreshAllControllerGeometry() {
  var settingLocation = normalizeControllerLocation(
    tc.settings.controllerLocation
  );
  tc.mediaElements.forEach(function(video) {
    if (!video || !video.vsc) return;
    var controllerEl = getControllerElement(video.vsc);
    if (video.vsc.anchoredLocationSetting !== settingLocation) {
      // A changed setting (options, site rule, route) wins over a P-cycled
      // or dragged position. Otherwise this runs on every navigation signal
      // and must not undo the user's per-controller placement.
      video.vsc.anchoredLocationSetting = settingLocation;
      applyControllerLocation(video.vsc, settingLocation);
    } else if (controllerEl && controllerEl.dataset.positionMode === "manual") {
      applyControllerMargins(controllerEl);
    } else {
      // Margins or the fullscreen offset may have changed; keep the anchor.
      applyControllerLocation(video.vsc, video.vsc.controllerLocation);
    }
    if (controllerEl) {
      controllerEl.style.opacity = String(tc.settings.controllerOpacity);
    }
    configureControllerAutoHide(video.vsc, video.vsc.div, false);
  });
}

/** Re-match site rules and refresh existing controllers once per URL. */
function reapplySiteRulesAndControllerGeometry() {
  if (tc.siteRuleAppliedHref === location.href) {
    return isSpeederActiveForCurrentPage();
  }

  applySiteRuleOverrides();
  if (!isSpeederActiveForCurrentPage()) {
    tc.mediaElements.slice().forEach(function(video) {
      removeController(video);
    });
    return false;
  }
  removeIneligibleMediaControllers();
  refreshAllControllerGeometry();
  return true;
}

function applyRememberedSpeedPolicy(video) {
  if (!video || !video.vsc) return false;
  var rememberedSpeed = getRememberedSpeed(video);
  if (!isValidSpeed(rememberedSpeed)) return false;

  video.vsc.targetSpeed = rememberedSpeed;
  video.vsc.targetSpeedSourceKey = getVideoSourceKey(video);
  video.vsc.targetSpeedOrigin = "policy";
  if (video.vsc.speedIndicator) {
    video.vsc.speedIndicator.textContent = rememberedSpeed.toFixed(2);
  }
  extendSpeedRestoreWindow(video);
  if (Math.abs(video.playbackRate - rememberedSpeed) > 0.01) {
    setSpeed(video, rememberedSpeed, false, false);
  }
  return true;
}

function shouldPreserveDesiredSpeed(video, speed) {
  if (!video || !video.vsc) return false;
  var desiredSpeed = getDesiredSpeed(video);
  if (!isValidSpeed(desiredSpeed) || Math.abs(speed - desiredSpeed) <= 0.01) {
    return false;
  }

  var preservesPausedTarget =
    video.paused === true &&
    (video.vsc.targetSpeedOrigin === "user" ||
      video.vsc.targetSpeedOrigin === "policy");

  return (
    preservesPausedTarget ||
    (typeof video.vsc.speedRestoreUntil === "number" &&
      video.vsc.speedRestoreUntil > Date.now())
  );
}

function setupListener(root) {
  root = root || document;
  if (root.vscRateListenerAttached) return;

  function updateSpeedFromEvent(video, options) {
    if (!video.vsc || !video.vsc.speedIndicator) return;
    var config = options || {};
    if (config.skipResetDisarm !== true) {
      video.vsc.resetToggleArmed = false;
    }
    var speed = video.playbackRate; // Preserve full precision (e.g. 0.01)
    video.vsc.speedIndicator.textContent = speed.toFixed(2);
    video.vsc.targetSpeed = speed;
    video.vsc.targetSpeedSourceKey = getVideoSourceKey(video);

    // A native ratechange has no trustworthy user-origin signal; sites emit the
    // same event when they clamp/reset speed. Durable intent is recorded only
    // by explicit Speeder actions (which pass shouldPersist).
    var shouldPersist = config.shouldPersist === true;
    if (config.preserveTargetOrigin !== true) {
      video.vsc.targetSpeedOrigin = shouldPersist ? "user" : "external";
    }
    if (shouldPersist) {
      rememberSourceSpeed(video, speed);
      tc.settings.lastSpeed = speed;
      schedulePersistLastSpeed(speed);
    }

    if (video.vsc) {
      if (speed === 1.0 || video.paused) video.vsc.stopSubtitleNudge();
      else video.vsc.startSubtitleNudge();
    }
  }

  root.addEventListener(
    "ratechange",
    function(event) {
      var video = event.target;
      if (!video || typeof video.playbackRate === "undefined" || !video.vsc)
        return;
      if (shouldIgnoreSuppressedRateChange(video)) return;
      var currentSpeed = video.playbackRate; // Preserve full precision (e.g. 0.01)
      var pendingRateChange = takePendingRateChange(video, currentSpeed);
      if (tc.settings.forceLastSavedSpeed) {
        if (pendingRateChange) {
          updateSpeedFromEvent(video, {
            skipResetDisarm: true,
            shouldPersist: pendingRateChange.shouldPersist === true,
            preserveTargetOrigin: true
          });
        } else {
          var forcedSpeed = sanitizeSpeed(tc.settings.lastSpeed, 1.0);
          if (Math.abs(currentSpeed - forcedSpeed) > 0.001) {
            setSpeed(video, forcedSpeed, false, false);
          } else {
            updateSpeedFromEvent(video, {
              shouldPersist: false,
              preserveTargetOrigin: true
            });
          }
        }
        event.stopImmediatePropagation();
      } else {
        var desiredSpeed = getDesiredSpeed(video);

        if (pendingRateChange) {
          updateSpeedFromEvent(video, {
            skipResetDisarm: true,
            shouldPersist: pendingRateChange.shouldPersist === true,
            preserveTargetOrigin: true
          });
          return;
        }

        if (shouldPreserveDesiredSpeed(video, currentSpeed)) {
          log(
            `Ignoring external rate change to ${currentSpeed.toFixed(4)} while preserving ${desiredSpeed.toFixed(4)}`,
            4
          );
          video.vsc.resetToggleArmed = false;
          video.vsc.speedIndicator.textContent = desiredSpeed.toFixed(2);
          scheduleSpeedRestore(video, desiredSpeed, "pause/play or seek");
          return;
        }

        updateSpeedFromEvent(video, { shouldPersist: false });
      }
    },
    true
  );
  root.vscRateListenerAttached = true;
}

function clearPendingInitialization(doc) {
  if (!doc || !doc.vscPendingInitializeHandler) return;

  var handler = doc.vscPendingInitializeHandler;
  doc.removeEventListener("DOMContentLoaded", handler);
  doc.removeEventListener("readystatechange", handler);

  if (doc.defaultView) {
    doc.defaultView.removeEventListener("load", handler);
  }

  delete doc.vscPendingInitializeHandler;
  doc.vscPendingForceReinit = false;
}

function tryInitializeDocument(doc, forceReinit) {
  if (!doc) return false;
  if (
    !tc.runtimeSettingsHydrated ||
    (!forceReinit && vscInitializedDocuments.has(doc)) ||
    !doc.body
  ) {
    return false;
  }

  initializeNow(doc, forceReinit);
  clearPendingInitialization(doc);
  return true;
}

function initializeWhenReady(doc, forceReinit = false) {
  if (!doc) return;
  doc.vscPendingForceReinit = doc.vscPendingForceReinit === true || forceReinit;

  if (tryInitializeDocument(doc, doc.vscPendingForceReinit)) {
    return;
  }

  if (doc.vscPendingInitializeHandler) return;

  var pendingInitializeHandler = function() {
    tryInitializeDocument(doc, doc.vscPendingForceReinit === true);
  };

  doc.vscPendingInitializeHandler = pendingInitializeHandler;
  doc.addEventListener("DOMContentLoaded", pendingInitializeHandler);
  doc.addEventListener("readystatechange", pendingInitializeHandler);

  if (doc.defaultView) {
    doc.defaultView.addEventListener("load", pendingInitializeHandler);
    doc.defaultView.setTimeout(pendingInitializeHandler, 0);
  } else {
    setTimeout(pendingInitializeHandler, 0);
  }
}

function isEditableShortcutTarget(event) {
  var path =
    event && typeof event.composedPath === "function"
      ? event.composedPath()
      : [event && event.target];

  return path.some(function(target) {
    if (!target || target.nodeType !== 1) return false;
    var nodeName = target.nodeName;
    var role = target.getAttribute && target.getAttribute("role");
    var contentEditable =
      target.getAttribute && target.getAttribute("contenteditable");
    return (
      nodeName === "INPUT" ||
      nodeName === "TEXTAREA" ||
      nodeName === "SELECT" ||
      target.isContentEditable ||
      (contentEditable !== null && contentEditable !== "false") ||
      role === "textbox" ||
      role === "searchbox" ||
      role === "combobox" ||
      role === "spinbutton"
    );
  });
}

// YouTube has its own M (mute), K and Space (play/pause) keys. When the same
// key is bound to the same toggle in Speeder, both would run and cancel out.
function isDuplicateYouTubeToggle(action, event) {
  if (!isOnYouTube() || event.shiftKey || event.altKey) return false;
  if (action === "muted") return event.code === "KeyM";
  if (action === "pause") {
    return event.code === "KeyK" || event.code === "Space";
  }
  return false;
}

function attachKeydownListeners(doc) {
  // Content scripts already run in every frame. Keeping each listener scoped
  // to its own frame avoids duplicate shortcuts and stale iframe ownership.
  var keyTarget = doc.defaultView || doc;
  if (keyTarget.vscKeydownListenerAttached) return;
  // Keys whose press was kept from the page. Their release has to stay hidden
  // too: YouTube plays or pauses when Space is released, not when it's pressed.
  var blockedKeyCodes = new Set();
  keyTarget.addEventListener(
    "keydown",
    function(event) {
      if (!tc.runtimeSettingsHydrated) return;
      if (
        // Alt and Shift are part of a binding; Ctrl/Cmd combos belong to
        // the browser.
        !event.getModifierState ||
        event.getModifierState("Control") ||
        event.getModifierState("Fn") ||
        event.getModifierState("Meta") ||
        event.getModifierState("Hyper") ||
        event.getModifierState("OS")
      ) {
        return;
      }

      // Cheapest rejection first: most keystrokes match no binding, so skip
      // the site-rule check and composedPath walk for them.
      var item = tc.settings.keyBindings.find(function(binding) {
        return matchesKeyBinding(binding, event);
      });
      if (!item) return;
      if (!isSpeederActiveForCurrentPage()) return;
      if (isEditableShortcutTarget(event)) return;

      if (!tc.mediaElements.length) {
        rescanShadowRootsForAction();
        if (!tc.mediaElements.length) return;
      }
      runAction(item.action, item.value, event);

      // The per-site "Block site from capturing keypress" option owns
      // propagation. Speeder still runs unblocked shortcuts, but the page
      // can receive them too when the user left that option off.
      if (
        item.force === true ||
        item.force === "true" ||
        isDuplicateYouTubeToggle(item.action, event)
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        blockedKeyCodes.add(event.code);
      }
    },
    true
  );
  keyTarget.addEventListener(
    "keyup",
    function(event) {
      if (!blockedKeyCodes.delete(event.code)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true
  );
  // A key released in another window or tab never sends its keyup here.
  keyTarget.addEventListener("blur", function(event) {
    if (event.target === keyTarget) blockedKeyCodes.clear();
  });
  keyTarget.vscKeydownListenerAttached = true;
}

function attachMediaTargetTracking(doc) {
  if (!doc || doc.vscMediaTargetTrackingAttached) return;
  doc.addEventListener(
    "mousemove",
    function(event) {
      if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {
        return;
      }
      if (
        !tc.lastPointerPosition ||
        tc.lastPointerPosition.document !== doc
      ) {
        tc.lastPointerPosition = { document: doc, x: 0, y: 0 };
      }
      tc.lastPointerPosition.x = event.clientX;
      tc.lastPointerPosition.y = event.clientY;
    },
    { capture: true, passive: true }
  );
  doc.vscMediaTargetTrackingAttached = true;
}

function attachMutationObserver(root) {
  attachShadowBridgeListener(root);
  if (root.vscMutationObserverAttached) return;

  var pendingControllerMountTargets = new Set();
  var pendingAddedCandidates = new Map();
  var pendingRemovedCandidates = new Map();
  var pendingAriaHiddenTargets = new Set();
  var mutationProcessingScheduled = false;
  var observer = new MutationObserver(function(mutations) {
    detectChallengeResources(mutations);
    mutations.forEach(function(mutation) {
      if (mutation.type === "childList") {
        // Text-only updates can still change a player's geometry. Preserve the
        // former mount reconciliation while keeping the lookup mount-scoped.
        pendingControllerMountTargets.add(mutation.target);
        mutation.addedNodes.forEach(function(node) {
          if (node.nodeType !== Node.ELEMENT_NODE) return;
          if (isSpeederControllerHost(node)) return;
          pendingAddedCandidates.set(node, {
            node: node,
            parent: mutation.target
          });
        });
        mutation.removedNodes.forEach(function(node) {
          if (node.nodeType !== Node.ELEMENT_NODE) return;
          if (isSpeederControllerHost(node)) return;
          pendingRemovedCandidates.set(node, {
            node: node,
            parent: mutation.target
          });
        });
        return;
      }

      if (
        mutation.type === "attributes" &&
        mutation.attributeName === "aria-hidden"
      ) {
        pendingAriaHiddenTargets.add(mutation.target);
      }
    });
    if (mutationProcessingScheduled) return;

    mutationProcessingScheduled = true;
    requestIdle(
      function() {
        mutationProcessingScheduled = false;
        var controllerMountTargets = pendingControllerMountTargets;
        var addedCandidates = Array.from(pendingAddedCandidates.values());
        var removedCandidates = Array.from(pendingRemovedCandidates.values());
        var ariaHiddenTargets = pendingAriaHiddenTargets;
        pendingControllerMountTargets = new Set();
        pendingAddedCandidates = new Map();
        pendingRemovedCandidates = new Map();
        pendingAriaHiddenTargets = new Set();

        // A detached shadow root can be suspended while this idle task is
        // queued. Ignore its stale summary; reconnecting the root performs a
        // fresh media scan.
        if (root.vscMutationObserver !== observer) return;

        compactMutationScanCandidates(removedCandidates).forEach(
          function(candidate) {
            scanNodeForMedia(
              candidate.node,
              candidate.node.parentNode || candidate.parent,
              false
            );
          }
        );
        compactMutationScanCandidates(addedCandidates).forEach(
          function(candidate) {
            scanNodeForMedia(
              candidate.node,
              candidate.node.parentNode || candidate.parent,
              true
            );
          }
        );

        ariaHiddenTargets.forEach(function(target) {
          if (
            target &&
            target.getAttribute &&
            target.getAttribute("aria-hidden") === "false"
          ) {
            scanNodeForMedia(
              target,
              target.parentNode || root.host || target,
              true
            );
          }
        });

        if (addedCandidates.length > 0) {
          // Reconnect shadow roots that were created while detached, including
          // roots nested below a larger subtree added in one DOM operation.
          resumeSuspendedObservedRoots(
            getObservedRootDocument(root)
          );
        }

        // Reconcile once per batch, not once per mutation. Large news/social
        // pages can emit hundreds of childList records in one render pass.
        if (controllerMountTargets.size > 0) {
          controllerMountTargets.forEach(function(mount) {
            var controllers = vscControllersByMount.get(mount);
            if (!controllers) return;
            Array.from(controllers).forEach(function(videoController) {
              if (!videoController || !videoController.div) return;
              remountControllerHost(videoController, mount);
            });
          });
        }

        if (removedCandidates.length > 0) {
          // Document selectors do not cross shadow boundaries. A detached
          // custom-element host can therefore hide media from the removed
          // subtree scan; prune once, then suspend detached-root observers.
          tc.mediaElements.slice().forEach(function(video) {
            if (!video || video.isConnected) return;
            removeController(video);
          });
          Array.from(vscDeferredMediaCandidates).forEach(function(media) {
            if (!media || media.isConnected) return;
            vscDeferredMediaCandidates.delete(media);
            disconnectBootstrapMediaSourceObserver(media);
            forgetPlayerChromeVerdict(media);
          });
          reconcileObservedRootConnections(
            getObservedRootDocument(root),
            false
          );
        }
      },
      { timeout: 1000 }
    );
  });

  observer.observe(root, {
    attributeFilter: ["aria-hidden", "src"],
    childList: true,
    subtree: true,
    attributes: true
  });

  if (root === document && vscChallengeObserver) {
    detectChallengeResources(vscChallengeObserver.takeRecords());
    vscChallengeObserver.disconnect();
    vscChallengeObserver = null;
  }

  root.vscMutationObserver = observer;
  root.vscMutationObserverAttached = true;
}

function scheduleMediaLifecycleReconcile(media, videoController) {
  if (
    !media ||
    !videoController ||
    videoController.lifecycleReconcileFrame !== null
  ) {
    return;
  }

  var doc = media.ownerDocument;
  var win = (doc && doc.defaultView) || window;
  videoController.lifecycleReconcileFrame = win.requestAnimationFrame(
    function() {
      videoController.lifecycleReconcileFrame = null;
      if (
        !media.isConnected ||
        media.vsc !== videoController ||
        !videoController.div
      ) {
        return;
      }

      var nextMount = getControllerMount(media);
      if (nextMount) setNormalControllerMount(videoController, nextMount);
      // A play/metadata event can arrive after fullscreenchange. Resolve the
      // active fullscreen boundary again instead of restoring the normal host.
      syncControllerFullscreenMount(videoController);
    }
  );
}

function attachMediaDetectionListeners(root) {
  if (root.vscMediaEventListenersAttached) return;

  var handleDetectedMedia = function(event) {
    var target = event.target;
    if (!isMediaElement(target)) return;
    // A (re)load can swap the player around the element; re-measure its chrome.
    if (event.type === "loadstart") vscPlayerChromeVerdicts.delete(target);

    var existingController = target.vsc;
    var geometryMount =
      existingController &&
      getControllerGeometryMount(existingController.controllerHostMount);
    var ambientSignatureMayNowApply = Boolean(
      target.nodeName === "VIDEO" &&
        target.autoplay === true &&
        (target.muted === true || target.defaultMuted === true) &&
        target.loop === true &&
        target.playsInline === true &&
        target.controls !== true &&
        !tc.settings.showAmbientLoopControls
    );
    if (
      tc.siteRuleAppliedHref === location.href &&
      !ambientSignatureMayNowApply &&
      existingController &&
      existingController.div &&
      existingController.div.isConnected &&
      existingController.structureSignature === getControllerStructureSignature() &&
      geometryMount &&
      isComposedDescendant(target, geometryMount)
    ) {
      // The controller's target-level lifecycle listeners own source and speed
      // updates. Defer the mount/geometry repair to one animation frame so a
      // lifecycle burst cannot force repeated synchronous layout.
      scheduleMediaLifecycleReconcile(target, existingController);
      return;
    }
    ensureController(target, target.parentElement || target.parentNode);
  };

  [
    "loadstart",
    "loadeddata",
    "loadedmetadata",
    "canplay",
    "playing",
    "play"
  ].forEach(function(eventName) {
    root.addEventListener(eventName, handleDetectedMedia, true);
  });
  root.vscMediaEventListenersAttached = true;
}

function scheduleNavigationRescan(event) {
  var nextHref = location.href;
  var urlChanged = window.vscLastObservedHref !== nextHref;
  var navigationSignaled = Boolean(event && event.type);
  var forceYouTubeReconcile = Boolean(
    event && event.type === "yt-navigate-finish"
  );
  if (!urlChanged && !navigationSignaled) return;

  if (urlChanged) {
    // A media identity belongs to the previous route, but viewport pointer
    // coordinates remain valid while the cursor is stationary. Keep them so
    // shortcuts can still choose the closest controller after an SPA swap.
    tc.lastInteractedMedia = null;
  }
  window.vscLastObservedHref = nextHref;
  window.vscNavigationForceDiscovery =
    window.vscNavigationForceDiscovery === true || forceYouTubeReconcile;
  if (!urlChanged && window.vscNavigationRescanTimer) return;
  clearTimeout(window.vscNavigationRescanTimer);
  window.vscNavigationRescanTimer = setTimeout(function() {
    window.vscNavigationRescanTimer = null;
    var forceDiscovery = window.vscNavigationForceDiscovery === true;
    window.vscNavigationForceDiscovery = false;
    reconcileAfterNavigation(document, forceDiscovery);
  }, 300);
}

function stopLocationWatch() {
  if (!window.vscLocationWatchTimer) return;
  clearInterval(window.vscLocationWatchTimer);
  window.vscLocationWatchTimer = null;
}

function startLocationWatchFallback() {
  if (
    window.vscLocationWatchTimer ||
    (window.vscPageShadowBridgeLoaded &&
      window.vscPageNavigationApiBridgeLoaded)
  ) {
    return;
  }
  window.vscLocationWatchTimer = setInterval(function() {
    if (window.vscLastObservedHref !== location.href) {
      scheduleNavigationRescan();
    }
  }, 1000);
}

function reconcileAfterNavigation(doc, forceDiscovery) {
  if (!tc.runtimeSettingsHydrated || !doc) {
    initializeWhenReady(doc, true);
    return;
  }

  var wasActive = isSpeederActiveForCurrentPage();
  var previouslyIncludedAudio = tc.settings.audioBoolean === true;
  var previouslyIncludedAmbient = tc.settings.showAmbientLoopControls === true;
  var previousStructureSignature = getControllerStructureSignature();

  if (tc.siteRuleAppliedHref !== location.href) applySiteRuleOverrides();
  var isActive = isSpeederActiveForCurrentPage();
  // Page hooks follow URL rules even while a SPA is replacing its body.
  if (!doc.body) {
    initializeWhenReady(doc, true);
    return;
  }

  if (!isActive) {
    deactivateMediaDiscovery(doc);
    vscInitializedDocuments.add(doc);
    return;
  }

  // Resuming roots parked while inactive rescans them, so media inserted while
  // disabled is found even when this route needs no full discovery.
  observeRoot(doc);
  resumeSuspendedObservedRoots(doc);
  removeIneligibleMediaControllers();
  var discoveryScopeExpanded = Boolean(
    !wasActive ||
      (!previouslyIncludedAudio && tc.settings.audioBoolean === true) ||
      (!previouslyIncludedAmbient &&
        tc.settings.showAmbientLoopControls === true)
  );
  var needsFullDiscovery = Boolean(
    forceDiscovery ||
      discoveryScopeExpanded ||
      vscMediaDiscoveryDeactivated ||
      !vscInitializedDocuments.has(doc) ||
      !window.vscPageShadowBridgeLoaded
  );
  vscMediaDiscoveryDeactivated = false;

  if (needsFullDiscovery) {
    scanRootForMedia(doc);
    rescanObservedMediaRoots(doc);
  } else {
    Array.from(vscDeferredMediaCandidates).forEach(function(media) {
      if (!media || !media.isConnected) {
        vscDeferredMediaCandidates.delete(media);
        forgetPlayerChromeVerdict(media);
        return;
      }
      ensureController(media, media.parentElement || media.parentNode);
    });
    var structureChanged =
      previousStructureSignature !== getControllerStructureSignature();
    tc.mediaElements.slice().forEach(function(media) {
      if (!media || !media.isConnected) {
        removeController(media);
        return;
      }
      if (
        structureChanged ||
        !media.vsc ||
        !media.vsc.div ||
        !media.vsc.div.isConnected
      ) {
        ensureController(media, media.parentElement || media.parentNode);
        return;
      }
      scheduleMediaLifecycleReconcile(media, media.vsc);
    });
  }

  refreshAllControllerGeometry();
  if (tc.settings.rememberSpeed || tc.settings.forceLastSavedSpeed) {
    tc.mediaElements.slice().forEach(applyRememberedSpeedPolicy);
  }
  vscInitializedDocuments.add(doc);
  flushPendingMediaCandidates();
}

function attachNavigationListeners() {
  if (window.vscNavigationListenersAttached) return;

  window.addEventListener("popstate", scheduleNavigationRescan);
  window.addEventListener("hashchange", scheduleNavigationRescan);
  /* YouTube often navigates without a history API call the extension can see first */
  if (typeof document !== "undefined" && isOnYouTube()) {
    document.addEventListener("yt-navigate-finish", scheduleNavigationRescan);
  }
  window.vscLastObservedHref = location.href;
  startLocationWatchFallback();
  window.vscNavigationListenersAttached = true;
}

function initializeNow(doc, forceReinit = false) {
  if ((!forceReinit && vscInitializedDocuments.has(doc)) || !doc.body) return;

  // Navigation must remain observable even while this URL is disabled, or a
  // later whitelisted SPA route can never reactivate the extension.
  attachNavigationListeners();
  if (typeof tc.videoController === "undefined") defineVideoController();
  if (tc.siteRuleAppliedHref !== location.href) applySiteRuleOverrides();
  var isActive = isSpeederActiveForCurrentPage();

  // Leave disabled pages untouched. Navigation listeners and the location
  // watch stay alive; every reactivation path (settings reload, tab un-pause,
  // SPA route) re-enters here or reconcileAfterNavigation and resumes roots.
  if (!isActive) {
    deactivateMediaDiscovery(doc);
    vscInitializedDocuments.add(doc);
    return;
  }

  var rediscoverAfterInactive = vscMediaDiscoveryDeactivated;
  vscMediaDiscoveryDeactivated = false;
  observeRoot(doc);
  resumeSuspendedObservedRoots(doc);
  removeIneligibleMediaControllers();
  // Warm the stylesheet so the first controller is rarely created unstyled.
  loadControllerShadowCss();

  attachKeydownListeners(doc);
  attachMediaTargetTracking(doc);

  if (forceReinit || rediscoverAfterInactive) {
    log("Force re-initialization requested", 4);
    // A root is normally scanned only once. A user-requested rescan must also
    // revisit media that was present but source-less during the initial scan,
    // and reactivation must find media inserted while observers were parked.
    scanRootForMedia(doc);
    rescanObservedMediaRoots(doc);
    refreshAllControllerGeometry();
    if (tc.settings.rememberSpeed || tc.settings.forceLastSavedSpeed) {
      tc.mediaElements.slice().forEach(applyRememberedSpeedPolicy);
    }
  }

  vscInitializedDocuments.add(doc);
  flushPendingMediaCandidates();
}

function setSpeed(
  video,
  speed,
  isInitialCall = false,
  isUserKeyPress = false,
  fromResetSpeedToggle = false
) {
  const numericSpeed = Number(speed);

  if (!isValidSpeed(numericSpeed)) {
    log(
      `Invalid speed rejected: ${speed}, must be between ${MIN_SPEED} and ${MAX_SPEED}`,
      2
    );
    return;
  }

  if (!video || !video.vsc || !video.vsc.speedIndicator) return;

  if (isUserKeyPress && !fromResetSpeedToggle) {
    video.vsc.resetToggleArmed = false;
  }

  log(
    `setSpeed: Target ${numericSpeed.toFixed(2)}. Initial: ${isInitialCall}. UserKeyPress: ${isUserKeyPress}`,
    4
  );
  video.vsc.speedIndicator.textContent = numericSpeed.toFixed(2);

  if (isUserKeyPress) {
    tc.settings.lastSpeed = numericSpeed;
    rememberSourceSpeed(video, numericSpeed);
    schedulePersistLastSpeed(numericSpeed);
  }

  // Update the target speed for nudge so it knows what to revert to
  video.vsc.targetSpeed = numericSpeed;
  video.vsc.targetSpeedSourceKey = getVideoSourceKey(video);
  if (isUserKeyPress) {
    video.vsc.targetSpeedOrigin = "user";
  }

  if (isUserKeyPress && !isInitialCall && video.vsc && video.vsc.div) {
    runAction("blink", 1000, null, video); // Pass video to blink
    extendSpeedRestoreWindow(video); // Protect against immediate site-driven resets
  }

  // Try YouTube's native speed API first — keeps subtitles in sync without nudge
  var usedNativeSpeed = false;
  if (Math.abs(video.playbackRate - numericSpeed) > 0.001) {
    rememberPendingRateChange(video, numericSpeed, isUserKeyPress);
    if (!tc.settings.forceLastSavedSpeed) {
      usedNativeSpeed = tryYouTubeNativeSpeed(video, numericSpeed);
    }
    if (!usedNativeSpeed) {
      try {
        video.playbackRate = numericSpeed;
      } catch (error) {
        if (video.vsc) video.vsc.pendingRateChange = null;
        log(`Unable to set playbackRate to ${numericSpeed}: ${error.message}`, 2);
        if (
          tc.settings.forceLastSavedSpeed ||
          (tc.settings.rememberSpeed && video.vsc.targetSpeedOrigin === "policy") ||
          Number(video.vsc.speedRestoreUntil) > Date.now()
        ) {
          scheduleSpeedVerification(video, numericSpeed, true);
        }
        return false;
      }
    }
  }
  if (
    tc.settings.forceLastSavedSpeed ||
    (tc.settings.rememberSpeed && video.vsc.targetSpeedOrigin === "policy") ||
    Number(video.vsc.speedRestoreUntil) > Date.now()
  ) {
    scheduleSpeedVerification(video, numericSpeed, true);
  }
  if (video.vsc) {
    if (numericSpeed === 1.0 || video.paused) {
      video.vsc.stopSubtitleNudge();
    } else if (usedNativeSpeed) {
      // YouTube's native API handles subtitle sync — no nudge needed
      video.vsc.stopSubtitleNudge();
    } else {
      video.vsc.startSubtitleNudge();
    }
  }
  return true;
}

function getMediaFromControllerEvent(event, candidates) {
  if (!event || !event.target || !event.target.getRootNode) return null;
  var root = event.target.getRootNode();
  var controllerHost = root && root.host;
  if (!controllerHost) return null;
  return candidates.find(function(video) {
    return video.vsc && video.vsc.div === controllerHost;
  }) || null;
}

function distanceSquaredToRect(x, y, rect) {
  if (!rect) return Infinity;
  var dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
  var dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
  return dx * dx + dy * dy;
}

function getClosestMediaToPointer(candidates, pointerPosition) {
  if (!pointerPosition || !Array.isArray(candidates)) return null;
  var best = null;
  var bestDistance = Infinity;

  candidates.forEach(function(video) {
    if (!video || !video.vsc || !video.isConnected) return;
    var rect = getCachedVideoRect(video);
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    var distance = distanceSquaredToRect(
      pointerPosition.x,
      pointerPosition.y,
      rect
    );
    if (distance < bestDistance) {
      best = video;
      bestDistance = distance;
    }
  });

  return best;
}

function resolveActionMediaTargets(event, specificVideo) {
  if (specificVideo && specificVideo.vsc) return [specificVideo];

  var docContext =
    event && event.target && event.target.ownerDocument
      ? event.target.ownerDocument
      : document;
  var candidates = tc.mediaElements.filter(function(video) {
    return Boolean(
      video &&
        video.vsc &&
        video.isConnected &&
        video.ownerDocument === docContext
    );
  });
  if (candidates.length <= 1) return candidates;

  var controllerMedia = getMediaFromControllerEvent(event, candidates);
  if (controllerMedia) {
    tc.lastInteractedMedia = controllerMedia;
    return [controllerMedia];
  }

  if (tc.settings.shortcutTargetMode === "all") return candidates;

  if (
    isOnYouTube() &&
    /^\/(watch|live)(\/|$)/.test(location.pathname)
  ) {
    var youtubeMain = candidates.find(function(video) {
      return video.closest && video.closest("#movie_player");
    });
    if (youtubeMain) return [youtubeMain];
  }

  var pointer =
    tc.lastPointerPosition && tc.lastPointerPosition.document === docContext
      ? tc.lastPointerPosition
      : null;
  var closest = getClosestMediaToPointer(candidates, pointer);
  if (closest) {
    tc.lastInteractedMedia = closest;
    return [closest];
  }

  if (
    tc.lastInteractedMedia &&
    candidates.indexOf(tc.lastInteractedMedia) !== -1
  ) {
    return [tc.lastInteractedMedia];
  }

  var primary = getPrimaryVideoElement(candidates);
  return primary ? [primary] : [];
}

function runAction(action, value, e) {
  log("runAction Begin", 5);
  const specificVideo = arguments[3] || null;
  var subtitleNudgeToggleValue = null;
  var mediaTagsToProcess = resolveActionMediaTargets(e, specificVideo);
  if (action === "settings") {
    chrome.runtime.sendMessage({ action: "openOptions" });
    return;
  }
  if (mediaTagsToProcess.length === 0 && rescanShadowRootsForAction()) {
    mediaTagsToProcess = resolveActionMediaTargets(e, specificVideo);
  }
  if (mediaTagsToProcess.length === 0 && action !== "display") return;

  if (action === "toggleSubtitleNudge" && mediaTagsToProcess.length > 0) {
    subtitleNudgeToggleValue = !isSubtitleNudgeEnabledForVideo(
      mediaTagsToProcess[0]
    );
  }

  mediaTagsToProcess.forEach(function(v) {
    if (!v.vsc) return; // Don't process videos without a controller
    var controller = v.vsc.div;
    const userDrivenActionsThatShowController = [
      "rewind",
      "advance",
      "previousFrame",
      "nextFrame",
      "faster",
      "slower",
      "louder",
      "softer",
      "reset",
      "fast",
      "move",
      "pause",
      "muted",
      "mark",
      "jump",
      "drag",
      "nudge",
      "toggleSubtitleNudge",
      "display"
    ];
    var subtitleNudgeActionBlocked =
      (action === "toggleSubtitleNudge" || action === "nudge") &&
      !isSubtitleNudgeAvailableForVideo(v);
    if (
      userDrivenActionsThatShowController.includes(action) &&
      action !== "display" &&
      !subtitleNudgeActionBlocked
    ) {
      showController(controller, 2000, true);
    }
    const numValue = keyBindingUtils.sanitizeActionValue(
      action,
      value,
      getKeyBindings(action, "value")
    );
    switch (action) {
      case "rewind":
        extendSpeedRestoreWindow(v);
        v.currentTime -= numValue;
        break;
      case "advance":
        extendSpeedRestoreWindow(v);
        v.currentTime += numValue;
        break;
      case "previousFrame":
      case "nextFrame":
        if (frameStepper && v.nodeName === "VIDEO") {
          frameStepper.step(v, action === "nextFrame" ? 1 : -1,
            getFrameStepperIdentity);
        }
        break;
      case "faster":
        var fasterStep = numValue;
        // Use grid-snapping: always move to the next multiple of fasterStep
        // Add a tiny epsilon (1% of step) to jump clear of the current point
        var newFasterSpeed = Math.ceil((v.playbackRate + (fasterStep * 0.01)) / fasterStep) * fasterStep;
        // Clean up JS floating point math (e.g. 0.30000000000000004 -> 0.30)
        newFasterSpeed = Math.round(newFasterSpeed * 1000) / 1000;
        setSpeed(v, Math.min(newFasterSpeed, MAX_SPEED), false, true);
        break;
      case "slower":
        var slowerStep = numValue;
        // Use grid-snapping: always move to the previous multiple of slowerStep
        // Subtract a tiny epsilon (1% of step) to jump clear of the current point
        var newSlowerSpeed = Math.floor((v.playbackRate - (slowerStep * 0.01)) / slowerStep) * slowerStep;
        // Clean up JS floating point math
        newSlowerSpeed = Math.round(newSlowerSpeed * 1000) / 1000;
        setSpeed(v, Math.max(newSlowerSpeed, MIN_SPEED), false, true);
        break;
      case "reset":
        resetSpeed(v, 1.0, false); // Use enhanced resetSpeed
        break;
      case "fast":
        var preferredSpeed = numValue;
        // Apply site-specific preferred speed override if available
        if (tc.activeSiteRule && tc.activeSiteRule.preferredSpeed !== undefined) {
          preferredSpeed = keyBindingUtils.sanitizeActionValue(
            "fast",
            tc.activeSiteRule.preferredSpeed,
            preferredSpeed
          );
        }
        resetSpeed(v, preferredSpeed, true);
        break;
      case "display":
        if (controller.classList.contains("vsc-hidden")) {
          controller.classList.remove("vsc-hidden");
          showController(controller, 2000, true);
        } else {
          controller.classList.add("vsc-hidden");
          // Clear any show state when explicitly hiding
          controller.classList.remove("vsc-show");
          controller.classList.remove("vsc-forced-show");
          if (controller.showTimeOut) {
            clearTimeout(controller.showTimeOut);
            controller.showTimeOut = undefined;
          }
        }
        break;
      case "blink":
        log(`Blink action: controller hidden=${controller.classList.contains("vsc-hidden")}, timeout=${controller.blinkTimeOut !== undefined}, duration=${numValue}`, 5);

        if (
          controller.classList.contains("vsc-hidden") ||
          controller.blinkTimeOut !== undefined
        ) {
          var restoreHidden =
            controller.restoreHiddenAfterBlink === true ||
            controller.classList.contains("vsc-hidden");

          if (controller.blinkTimeOut !== undefined) {
            clearTimeout(controller.blinkTimeOut);
          }

          controller.restoreHiddenAfterBlink = restoreHidden;
          controller.classList.remove("vsc-hidden");
          log(`Controller shown, setting timeout for ${numValue || 1000}ms`, 5);

          controller.blinkTimeOut = setTimeout(() => {
            if (controller.restoreHiddenAfterBlink === true) {
              controller.classList.add("vsc-hidden");
              log("Controller auto-hidden after blink timeout", 5);
            } else {
              log("Controller kept visible", 5);
            }
            controller.restoreHiddenAfterBlink = false;
            controller.blinkTimeOut = undefined;
          }, numValue || 1000);
        }
        break;
      case "drag":
        if (e) handleDrag(v, e);
        break;
      case "move":
        cycleControllerLocation(v);
        break;
      case "pause":
        pause(v);
        break;
      case "muted":
        muted(v);
        break;
      case "louder":
        volumeUp(v, Number.isFinite(numValue) ? numValue : 0.1);
        break;
      case "softer":
        volumeDown(v, Number.isFinite(numValue) ? numValue : 0.1);
        break;
      case "mark":
        setMark(v);
        break;
      case "jump":
        jumpToMark(v);
        break;
      case "toggleSubtitleNudge":
        setSubtitleNudgeEnabledForVideo(v, subtitleNudgeToggleValue);
        break;
      case "nudge":
        setSubtitleNudgeEnabledForVideo(
          v,
          !isSubtitleNudgeEnabledForVideo(v)
        );
        break;
    }
  });
  log("runAction End", 5);
}

function pause(v) {
  if (v.paused) v.play().catch((e) => log(`Play err:${e.message}`, 2));
  else v.pause();
}

function resetSpeed(v, target, isFastKey = false) {
  const videoId = getVideoSourceKey(v);
  const currentSpeed = v.playbackRate;

  if (isFastKey) {
    // G key: Toggle between current speed and preferred speed (e.g., 1.8)
    const preferredSpeed = target;
    const lastToggle = lastToggleSpeed[videoId] || currentSpeed;

    if (Math.abs(currentSpeed - preferredSpeed) < 0.01) {
      // Currently at preferred speed, toggle to the last speed
      setSpeed(v, lastToggle, false, true);
    } else {
      // Not at preferred speed, save current as toggle speed and go to preferred
      rememberToggleSpeed(videoId, currentSpeed);
      setSpeed(v, preferredSpeed, false, true);
    }
  } else {
    // R key: Toggle between current speed and 1.0
    const resetSpeedValue = 1.0;
    const lastToggle = lastToggleSpeed[videoId] || currentSpeed;

    if (Math.abs(currentSpeed - resetSpeedValue) < 0.01) {
      // Currently at 1.0, toggle to the last speed (or 1.8 if no history)
      const speedToRestore =
        Math.abs(lastToggle - 1.0) < 0.01
          ? getKeyBindings("fast") || 1.8
          : lastToggle;
      setSpeed(v, speedToRestore, false, true, true);
    } else {
      // Not at 1.0, save current as toggle speed and go to 1.0
      rememberToggleSpeed(videoId, currentSpeed);
      v.vsc.resetToggleArmed = true;
      setSpeed(v, resetSpeedValue, false, true, true);
    }
  }
}

function muted(v) {
  var nextMuted = !v.muted;
  v.muted = nextMuted;
  try {
    var ytApi = getYouTubePlayerApi(v);
    if (!ytApi) return;
    var setMuted = nextMuted ? ytApi.mute : ytApi.unMute;
    if (typeof setMuted === "function") setMuted.call(ytApi);
  } catch (e) {
    log("YouTube native mute failed", 3);
  }
}

function getYouTubePlayerApi(video) {
  if (!isOnYouTube()) return null;
  try {
    var playerEl =
      (video && typeof video.closest === "function"
        ? video.closest(".html5-video-player") : null) ||
      document.getElementById("movie_player") ||
      document.querySelector(".html5-video-player");
    if (!playerEl) return null;
    return playerEl.wrappedJSObject || playerEl;
  } catch (e) {
    log("YouTube native player unavailable", 3);
    return null;
  }
}

function syncYouTubePlayerVolume(video, volume) {
  if (typeof volume !== "number" || !isFinite(volume) || volume < 0 || volume > 1) return;
  // Keep YouTube's controls in sync; page methods receive only validated
  // primitives on YouTube hosts, and failures leave native media controls usable.
  try {
    var ytApi = getYouTubePlayerApi(video);
    if (!ytApi) return;
    var setVolume = ytApi.setVolume;
    if (typeof setVolume !== "function") return;
    setVolume.call(ytApi, Math.round(volume * 100));
    if (volume > 0) {
      var unMute = ytApi.unMute;
      if (typeof unMute === "function") unMute.call(ytApi);
    }
  } catch (e) {
    log("YouTube native volume failed", 3);
  }
}

function setVideoVolume(video, targetVolume) {
  var nextVolume = Math.max(0, Math.min(1, Number(targetVolume.toFixed(2))));
  video.volume = nextVolume;
  if (nextVolume > 0 && video.muted) {
    video.muted = false;
  }
  syncYouTubePlayerVolume(video, nextVolume);
}

function volumeUp(v, value) {
  setVideoVolume(v, v.volume + value);
}

function volumeDown(v, value) {
  setVideoVolume(v, v.volume - value);
}

function setMark(v) {
  v.vsc.mark = v.currentTime;
}

function jumpToMark(v) {
  if (v.vsc && typeof v.vsc.mark === "number") {
    extendSpeedRestoreWindow(v);
    v.currentTime = v.vsc.mark;
  }
}

function handleDrag(video, e) {
  const c = video.vsc.div;
  const dragController = video.vsc;
  if (dragController.dragCleanup) dragController.dragCleanup();
  const sC = convertControllerToManualPosition(video.vsc);
  if (!sC) return;
  var pE =
    getControllerGeometryMount(video.vsc.controllerHostMount) ||
    c.parentElement ||
    (c.parentNode && c.parentNode.host);
  if (!pE || typeof pE.addEventListener !== "function") return;
  var nextParent = pE.parentElement;
  while (
    nextParent &&
    nextParent.offsetHeight === pE.offsetHeight &&
    nextParent.offsetWidth === pE.offsetWidth
  ) {
    pE = nextParent;
    nextParent = pE.parentElement;
  }
  video.classList.add("vcs-dragging");
  sC.classList.add("dragging");
  const iXY = [e.clientX, e.clientY],
    iCXY = [parseInt(sC.style.left), parseInt(sC.style.top)];
  const sD = (e) => {
    sC.style.setProperty(
      "left",
      iCXY[0] + e.clientX - iXY[0] + "px",
      "important"
    );
    sC.style.setProperty(
      "top",
      iCXY[1] + e.clientY - iXY[1] + "px",
      "important"
    );
  };
  const eD = () => {
    pE.removeEventListener("mousemove", sD);
    pE.removeEventListener("mouseup", eD);
    pE.removeEventListener("mouseleave", eD);
    sC.classList.remove("dragging");
    video.classList.remove("vcs-dragging");
    if (dragController.dragCleanup === eD) {
      dragController.dragCleanup = null;
    }
  };
  dragController.dragCleanup = eD;
  pE.addEventListener("mouseup", eD);
  pE.addEventListener("mouseleave", eD);
  pE.addEventListener("mousemove", sD);
}

function showController(controller, duration = 2000, forced = false) {
  if (!controller || typeof controller.classList === "undefined") return;
  var restoreHidden =
    controller.restoreHiddenAfterShow === true ||
    controller.classList.contains("vsc-hidden");

  controller.restoreHiddenAfterShow = restoreHidden;
  controller.classList.remove("vsc-hidden");
  controller.classList.add("vsc-show");
  if (forced) {
    controller.classList.add("vsc-forced-show");
  }

  if (controller.showTimeOut !== undefined) {
    clearTimeout(controller.showTimeOut);
  }

  controller.showTimeOut = setTimeout(function() {
    controller.classList.remove("vsc-show");
    controller.classList.remove("vsc-forced-show");
    if (controller.restoreHiddenAfterShow === true) {
      controller.classList.add("vsc-hidden");
    }
    controller.restoreHiddenAfterShow = false;
    controller.showTimeOut = undefined;
  }, duration);
}

// Keep each controller inside the subtree promoted to the fullscreen top layer,
// then restore its normal player-local mount when fullscreen exits.
function handleFullscreenControllerTransition() {
  tc.mediaElements.forEach(function(video) {
    if (video.vsc) {
      scheduleControllerFullscreenSettle(video.vsc);
    }
  });
}

function cleanupControllerFullscreenSettle(controller) {
  var win = controller.video.ownerDocument.defaultView || window;
  if (controller.fullscreenSettleFrame != null) {
    win.cancelAnimationFrame(controller.fullscreenSettleFrame);
    controller.fullscreenSettleFrame = null;
  }
  (controller.fullscreenSettleTimers || []).forEach(function(timer) {
    win.clearTimeout(timer);
  });
  controller.fullscreenSettleTimers = [];
}

function scheduleControllerFullscreenSettle(controller) {
  cleanupControllerFullscreenSettle(controller);
  var win = controller.video.ownerDocument.defaultView || window;
  var settle = function() {
    if (controller.video.vsc !== controller || !controller.video.isConnected) return;
    // Re-evaluate ownership each time: players can move or resize after the
    // fullscreen animation, and a closed popover is no longer in the top layer.
    syncControllerFullscreenMount(controller);
    configureControllerAutoHide(controller, controller.div, false);
    if (isOnYouTube()) {
      controller.div.classList.remove("vsc-idle-hidden");
      if (controller.syncYouTubeAutoHide) controller.syncYouTubeAutoHide();
    }
    if (controller.controllerHostResetGeometry) controller.controllerHostResetGeometry();
    var element = getControllerElement(controller);
    if (element && element.dataset.positionMode !== "manual") {
      applyControllerLocation(controller, controller.controllerLocation);
    }
  };
  settle();
  controller.fullscreenSettleFrame = win.requestAnimationFrame(function() {
    controller.fullscreenSettleFrame = null;
    settle();
  });
  controller.fullscreenSettleTimers = [150, 400, 900, 1600].map(function(delay) {
    return win.setTimeout(settle, delay);
  });
}

function attachFullscreenListeners(doc) {
  if (!doc || doc.vscFullscreenListenersAttached) return;
  [
    "fullscreenchange",
    "webkitfullscreenchange",
    "mozfullscreenchange",
    "MSFullscreenChange"
  ].forEach(function(eventName) {
    doc.addEventListener(eventName, handleFullscreenControllerTransition);
  });
  doc.vscFullscreenListenersAttached = true;
}
