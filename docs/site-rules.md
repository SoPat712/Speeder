# Site rules

A site rule changes Speeder's settings on the pages it matches. Use one to turn Speeder off somewhere, move the
controller on one site, or give a site its own shortcuts.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/site-rules-dark.webp">
  <img src="images/site-rules-light.webp" alt="The Site rules section of Speeder's settings with the three built-in YouTube rules" width="773" height="395">
</picture>

## Add a rule

The quick way: open the site, click the Speeder button in the toolbar and choose **Add current site**. The settings
open with a rule for that site ready to edit.

You can also click **Add Site Rule** under **Site rules** in the settings and write the address yourself.

Each rule has groups that start with **Override**. A group you leave off keeps following your general settings, so turn
on only what you want to be different.

## Turn Speeder off on a site

Open the site's rule and set **Speeder on this site** to **Always off**.

It works the other way around too. Turn off **Enable** under **Defaults**, and Speeder only runs on sites whose rule says
**Always on**. Rules set to **Follow global setting** do whatever **Enable** says.

## What a rule matches

| Rule | Matches |
| --- | --- |
| `example.com` | example.com and all its subdomains |
| `*.example.com` | The subdomains only |
| `example.com/videos` | Addresses there that start with /videos |
| `https://example.com` | The same as `example.com`, over HTTPS only |
| `/^https:\/\/example\.com\/watch/` | Whatever the regular expression matches |

A plain address is enough for most sites. Anything between two slashes is read as a regular expression and tested
against the whole address.

If several rules match a page, Speeder combines them. Where two of them change the same setting, the rule further down
the list wins.

## The built-in rules

Speeder comes with rules for YouTube videos, YouTube Shorts and Shorts on YouTube's mobile site. The Shorts rules keep
the controller clear of the buttons, and carry your speed over to the next Short. You can edit or remove them like any
other rule.
