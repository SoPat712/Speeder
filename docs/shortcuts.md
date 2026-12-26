# Shortcuts

Shortcuts work on any page where Speeder has found a video. They stay out of the way while you type in a text field.

| Key | Action | Amount |
| --- | --- | --- |
| `S` | Decrease speed | 0.1 |
| `D` | Increase speed | 0.1 |
| `R` | Reset to normal speed, and back again | |
| `G` | Preferred speed, and back again | 1.8 |
| `Z` | Rewind | 10 seconds |
| `X` | Advance | 10 seconds |
| `V` | Show or hide the controller | |
| `P` | Move the controller | |
| `N` | Turn subtitle nudge on or off for this video | |

Speeds go from 0.1 to 16. Firefox itself mutes the sound below 0.25 and above 4.

`N` only does something once you've turned on [subtitle nudge](settings.md#subtitle-sync).

## Change a shortcut

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/shortcuts-dark.webp">
  <img src="images/shortcuts-light.webp" alt="The Shortcuts section of Speeder's settings, listing each action with its key and amount" width="773" height="697">
</picture>

1. Click the Speeder button in the toolbar, then **Settings**.
2. Under **Shortcuts**, click the key you want to change and press the new one.
3. Change the amount next to it if the action has one.

Changes save by themselves. `Backspace` clears a key and `Escape` disables a shortcut you don't want. Increase speed and
Decrease speed always need a key.

You can also use `Shift`, `Alt` or `Alt+Shift` with a key (Alt is Option on a Mac). `S` and `Shift+S` are two different
shortcuts. Combinations with Ctrl or Cmd belong to Firefox and Speeder ignores them. If two shortcuts share a key, the
settings warn you.

## Add a shortcut

Pick an action from **Add shortcut…** and give it a key. You can add the same action more than once with different
amounts. For example, make a few Preferred speed shortcuts for 1.25, 1.5 and 2, and jump straight to the one you want.

These actions have no key until you add one:

- Play / Pause
- Mute / Unmute
- Increase volume and Decrease volume
- Previous frame and Next frame, to step through a video one frame at a time
- Set marker and Jump to marker, to remember a spot in the video and go back to it

## When a site uses the same key

Some sites have their own shortcuts, and one key press then does two things. Add a [site rule](site-rules.md) for that
site, turn on **Override shortcuts for this site**, add the shortcut there and turn on **Block site from capturing
keypress**. The key then goes to Speeder only.

You don't need that for mute on `M` or play and pause on `K` or `Space` on YouTube. Speeder already keeps those from
running twice.

## More than one video on the page

Speeder controls the playing video closest to your pointer. To change all of them at once, set **Keyboard shortcut
target** to **All videos on the page** in the settings.
