# Privacy

Speeder collects nothing about you. It has no account, no analytics and no ads. What it stores stays in Firefox, and I
never see any of it.

This page covers the Speeder add-on for Firefox (version 6.2.0) and this website.

## What Speeder stores

All of it is kept in Firefox's own storage for the add-on:

- **Your settings**, which include your shortcuts and your site rules. A site rule holds the address you wrote in it.
- **The last speed you used**, as a single number.
- **Custom button icons**, if you picked any.
- **Remembered speeds**, only where **Remember playback speed** is on. For up to 200 videos, Speeder keeps the address of
  the video file, the speed and the time you last changed it. The setting is off by default, except on YouTube Shorts,
  and YouTube's videos have no lasting address, so they never end up in this list.

The video addresses can say something about what you watched. They stay on your computer and are never synced or included
in an export. Speeder doesn't save them from private windows. Versions up to 6.1.1 did, if you had allowed Speeder there
and turned that setting on. **Restore Defaults** removes any that are left.

**Restore Defaults** in the settings clears all of this. Uninstalling Speeder removes it too.

## Firefox Sync

If you use Firefox Sync with add-ons turned on, Firefox copies your settings, site rules and last speed to your other
computers. That runs through Mozilla under
[their privacy notice](https://www.mozilla.org/privacy/firefox/), and you can turn it off in Firefox's settings.

## Why it asks for access to all websites

A video can be on any page, so Speeder has to run on every page to find it. There it looks for video and audio players,
checks the page's address against your site rules, and listens for your shortcuts. It doesn't record the pages you visit
or what you type.

On YouTube it also calls the player's own speed, volume and mute controls, so that YouTube's buttons show the right
thing.

One thing to know: a website can always see how fast its own video is playing, so it can notice that you changed the
speed. That's true for any speed control.

## What you choose to share

**Copy diagnostics** puts a short report on your clipboard, and nothing is sent. It has your Speeder and Firefox versions,
your system, your main settings and the site's name without the full address. You decide whether to paste it anywhere.

Links to GitHub and the donation pages only open when you click them.

## Network requests

Version 6.2.0 doesn't make any: its icons and everything else it needs come with the add-on. If a later version uses the
network for something, this page will say what it sends and where.

## Installing it

Speeder is downloaded from addons.mozilla.org, which is run by Mozilla. They show me totals, like how many people use it
each day, and nothing about who you are.

## This website

The site is a set of static pages on GitHub Pages. It sets no cookies, has no tracking and loads nothing from other
sites. GitHub hosts it and may log visits, as described in the
[GitHub privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).

## Questions

Email [speeder@joshpatra.me](mailto:speeder@joshpatra.me). If this page ever changes, you can see how in
[its history](https://github.com/SoPat712/Speeder/commits/dev/docs/privacy.md).
