# GuidaTV in the United States

For antenna TV, start with the local stations you actually receive. A station's network affiliation alone is usually insufficient to match the guide to its stream.

1. **Get the listings.** In Schedules Direct, choose the over-the-air lineup for your ZIP code. If you have a different provider, choose the lineup that corresponds to it. Configure the XMLTV grabber once and schedule it to regenerate `guide.xml`. [Schedules Direct FAQ](https://www.schedulesdirect.org/faq) · [XMLTV grabber documentation](https://github.com/XMLTV/xmltv/blob/master/grab/zz_sdjson_sqlite/tv_grab_zz_sdjson_sqlite)

   ```sh
   tv_grab_zz_sdjson_sqlite --configure
   tv_grab_zz_sdjson_sqlite --output guide.xml
   ```

2. **Get the streams.** If you use an antenna with an HDHomeRun, scan for stations on the tuner and use the stream URLs from its lineup. Match by station call sign and virtual channel, including subchannels such as `7.2`. For an existing M3U source, select the corresponding local entries. You can skip this step for a guide-only setup. [HDHomeRun HTTP development guide](https://www.silicondust.com/hdhomerun/hdhomerun_http_development.pdf)
3. **Connect one station first.** Follow the [custom setup](international-setup.md) with one XMLTV channel and its matched playlist entry. Choose your local time zone, for example `America/New_York`, `America/Chicago`, `America/Denver` or `America/Los_Angeles`. Check that a known airing is shown at the expected local time. If you configured an SMB share, try a short recording before adding more stations.

If you already use an HDHomeRun tuner and a guide in Jellyfin, keep that setup for Jellyfin's own DVR. Use the GuidaTV plugin when you want Jellyfin to schedule into GuidaTV's queue and use its film watchlist. [Jellyfin integration](international-setup.md#connect-to-jellyfin)
