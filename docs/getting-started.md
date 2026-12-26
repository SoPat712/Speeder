# Getting started

Install Speeder from [addons.mozilla.org](https://addons.mozilla.org/firefox/addon/speeder/), then open any page with a
video. If the page was already open, reload it once.

Firefox will tell you that Speeder can access your data for all websites. It needs that because a video can be on any
page. [Privacy](privacy.md) explains what it does with it (not much).

## The controller

You'll see a small speed readout in the top left corner of the video. Move your pointer over it and the buttons appear:

| Button | What it does |
| --- | --- |
| « | Goes back 10 seconds |
| − | Slows down by 0.1 |
| + | Speeds up by 0.1 |
| » | Skips ahead 10 seconds |
| × | Hides the controller |

Is it covering something? Drag it by the speed number, or press `P` to move it to the next corner or edge. Press `V` to
hide it, and `V` again to bring it back.

You can choose which buttons are on the bar, and in what order, under **Control bars** in the
[settings](settings.md#control-bars).

## The keys

This is how I'd use it. With a video on the page, press `D` to go faster and `S` to go slower. `R` goes back to normal
speed, and `R` again returns to the speed you had. `G` switches between your current speed and your preferred one (1.8
until you change it).

The full list is in [Shortcuts](shortcuts.md).

## The toolbar button

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/popup-dark.webp">
  <img src="images/popup-light.webp" alt="Speeder's toolbar popup, with a speed control and buttons for rescanning the page, pausing on this tab and opening settings" width="260" height="423">
</picture>

Firefox may have put Speeder behind the puzzle piece in the toolbar. Pin it if you use it often. The popup can:

- change the speed, with the same buttons as the controller
- **Rescan page for videos**, for a player that showed up late
- **Force last saved speed**, for a player that keeps resetting it
- **Pause on this tab**, which turns Speeder off here until you resume it or close the tab
- **Disable** Speeder everywhere
- **Add current site**, which starts a [site rule](site-rules.md) for the page you're on
