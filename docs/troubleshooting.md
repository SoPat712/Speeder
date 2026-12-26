# Troubleshooting

## There's no controller on the video

Try these in order:

1. Reload the page. Pages that were open when you installed Speeder need it once.
2. Press `V`, in case the controller is hidden.
3. Click the Speeder button in the toolbar. If it says **Enable**, Speeder is off, so click that. If it says it's paused
   on this tab, resume it.
4. Click **Rescan page for videos**. Some players only show up after you press play.
5. Check whether a [site rule](site-rules.md) turns Speeder off there.

Some pages won't work at all:

- Firefox doesn't let any add-on run on its own pages or on addons.mozilla.org.
- Speeder stays off Google Meet and Cloudflare's "checking your browser" pages on purpose.
- A player that doesn't use a normal HTML5 video can't be controlled.

Sound without a video? Turn on **Work on audio** in the [settings](settings.md#general).

## A shortcut does nothing

Click somewhere on the page first. Shortcuts are ignored while the cursor is in a text field, and a video inside a frame
only hears the keyboard after you've clicked in that frame.

If a key does something else as well, the site uses it too.
[Block the site from seeing it](shortcuts.md#when-a-site-uses-the-same-key).

## The speed keeps going back to normal

The player is resetting it. Add a [site rule](site-rules.md) for that site, turn on **Override playback for this site**
and then **Force last saved speed**.

## The subtitles are out of sync

Turn on [subtitle nudge](settings.md#subtitle-sync).

## The controller is in the way

Press `P` until it's somewhere better, or drag it by the speed number. To move it for good, change **Default controller
location** in the settings, or set it for one site with a rule.

## The wrong video changes speed

Speeder picks the playing video closest to your pointer, so point at the one you mean.

## Still stuck?

[Open an issue on GitHub](https://github.com/SoPat712/Speeder/issues) and I'll have a look. It really helps if you include
a link to the page and the output of **Copy diagnostics**, which is in the toolbar popup. That holds your Speeder and
Firefox versions, your main settings and the site's name, but not the full address. Have a read before you paste it.

Found a security or privacy problem? Please email [speeder@joshpatra.me](mailto:speeder@joshpatra.me) instead.
