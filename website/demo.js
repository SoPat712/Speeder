// Speeder's default shortcuts and controller, on the home page's video. If the
// visitor already has Speeder and it has taken over the video, this steps aside
// so a key doesn't act twice.
(function () {
  "use strict";

  var PREFERRED = 1.8;
  var KEYS = {
    KeyS: "slower",
    KeyD: "faster",
    KeyR: "reset",
    KeyG: "fast",
    KeyZ: "rewind",
    KeyX: "advance",
    KeyV: "display"
  };

  var stage = document.getElementById("stage");
  var video = document.getElementById("video");
  var controller = document.getElementById("controller");
  var readout = document.getElementById("speed");
  var played = document.getElementById("played");
  var clock = document.getElementById("time");
  var play = document.getElementById("play");

  var lastSpeed = PREFERRED;
  var onScreen = true;
  var wantsToPlay =
    !matchMedia("(prefers-reduced-motion: reduce)").matches &&
    !(navigator.connection && navigator.connection.saveData);

  function speederIsHere() {
    return Boolean(stage.querySelector(".vsc-controller"));
  }

  function setSpeed(value) {
    video.playbackRate = Math.min(16, Math.max(0.1, Math.round(value * 10) / 10));
  }

  // Reset and Preferred speed go back to the earlier speed when used twice.
  function toggleSpeed(target) {
    var speed = video.playbackRate;
    if (Math.abs(speed - target) < 0.01) {
      setSpeed(lastSpeed);
    } else {
      lastSpeed = speed;
      setSpeed(target);
    }
  }

  function seek(seconds) {
    var end = (video.duration || 60) - 0.1;
    video.currentTime = Math.min(end, Math.max(0, video.currentTime + seconds));
  }

  var actions = {
    slower: function () { setSpeed(video.playbackRate - 0.1); },
    faster: function () { setSpeed(video.playbackRate + 0.1); },
    reset: function () { toggleSpeed(1); },
    fast: function () { toggleSpeed(PREFERRED); },
    rewind: function () { seek(-10); },
    advance: function () { seek(10); },
    display: function () { controller.classList.toggle("hidden"); }
  };

  stage.addEventListener("click", function (event) {
    var button = event.target.closest("[data-action]");
    if (button) actions[button.dataset.action]();
  });

  document.addEventListener("keydown", function (event) {
    if (!onScreen || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    var action = KEYS[event.code];
    if (!action) return;
    if (!speederIsHere()) actions[action]();
    var key = stage.querySelector(".keys [data-action=" + action + "]");
    key.classList.add("pressed");
    setTimeout(function () { key.classList.remove("pressed"); }, 140);
  });

  function sync() {
    if (wantsToPlay && onScreen) video.play().catch(function () {});
    else video.pause();
    play.textContent = wantsToPlay ? "Pause" : "Play";
  }
  play.addEventListener("click", function () {
    wantsToPlay = !wantsToPlay;
    sync();
  });

  video.addEventListener("ratechange", function () {
    readout.textContent = video.playbackRate.toFixed(2);
    controller.hidden = speederIsHere();
  });
  video.addEventListener("timeupdate", function () {
    var second = Math.floor(video.currentTime);
    clock.textContent = "0:" + (second < 10 ? "0" : "") + second;
    played.style.transform = "scaleX(" + video.currentTime / (video.duration || 60) + ")";
    controller.hidden = speederIsHere();
  });

  new IntersectionObserver(function (entries) {
    onScreen = entries[entries.length - 1].isIntersecting;
    sync();
  }).observe(stage);
  sync();
})();
