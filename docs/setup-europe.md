# GuidaTV in Europe

Choose a guide source that covers the channels you can receive. With a supported DVB-T/T2 tuner, Tvheadend can collect the guide carried in the broadcast. It can also import listings from a separate XMLTV grabber and serve both a playlist and XMLTV to other applications. Start with one channel, even if your tuner receives many. [Tvheadend electronic programme guide](https://docs.tvheadend.org/documentation/configuration/electronic-program-guide) · [Tvheadend URL documentation](https://github.com/tvheadend/tvheadend/blob/master/docs/markdown/url.md)

| Country | Example listings source | Example server time zone |
| --- | --- | --- |
| United Kingdom | Freeview via the `freeview.co.uk` grabber | `Europe/London` |
| France | France Télévisions via `france.tv`. For other channels, check a wider source such as `guidetnt.com`. | `Europe/Paris` |
| Germany | The `web.magentatv.de` grabber for channels in that catalogue, or the broadcast guide from Tvheadend | `Europe/Berlin` |
| Spain | The `programacion-tv.elpais.com` grabber, or the broadcast guide from Tvheadend | `Europe/Madrid` |

The site list tracks the status of each grabber. A listings source reflects its own channel catalogue and can change. [iptv-org EPG source catalogue](https://github.com/iptv-org/epg/blob/master/SITES.md)

1. **Export the listings.** With Tvheadend, start with its `/xmltv/channels` export. If you have installed `iptv-org/epg`, the example below generates a Freeview guide from its working directory. Substitute the corresponding site for another source. [iptv-org EPG instructions](https://github.com/iptv-org/epg#usage)

   ```sh
   npm run grab --- --sites=freeview.co.uk --output=guide.xml
   ```

2. **Pick the streams.** Use the HTTP stream URLs from your tuner, Tvheadend or a playlist provider you can access. One source may carry several regional versions of the same network, so select the guide entry that matches the actual stream.
3. **Bring them into GuidaTV.** Follow the [custom setup](international-setup.md), normalise and match the channel IDs, then compare the guide with a known local airing. If you want recordings, configure your SMB share and try a short capture first.
