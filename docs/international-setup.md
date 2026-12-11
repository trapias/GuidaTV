# GuidaTV with your own TV guide

GuidaTV ships with Italian listings, streams and menus. You can use a separate Docker Compose instance to browse your own XMLTV listings and, with matching streams and an SMB share, try GuidaTV recordings. This setup uses the current code. See the [United States guide](setup-us.md) or the [Europe guide](setup-europe.md) for examples of where to get listings and streams.

## Start with an XMLTV file

1. From the repository root, create the local configuration and save your listings as `data/international/guide/guide.xml`. If your source provides `.xml.gz`, decompress it first. Schedule your grabber to regenerate the file so the guide stays current.

   ```sh
   mkdir -p data/international/guide
   test -e data/international/compose.env || cp .env.example data/international/compose.env
   test -e data/international/custom.m3u || printf '#EXTM3U\n' > data/international/custom.m3u
   ```

2. Save the following as `data/international/compose.yml`. Replace `America/New_York` with your IANA time zone. The `!override` tag requires Docker Compose 2.24.4 or newer. For a Jellyfin server running separately, set `GUIDATV_BIND` in `compose.env` to a trusted network interface that Jellyfin can reach. [Docker Compose merge reference](https://docs.docker.com/reference/compose-file/merge/#replace-value) · [GuidaTV network settings](../README.md#installazione-rapida-con-docker)

   ```yaml
   services:
     guide:
       image: python:3-alpine
       command: ["python", "-m", "http.server", "8000", "--directory", "/guide"]
       volumes:
         - ./data/international/guide:/guide:ro
       healthcheck:
         test: ["CMD", "python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/guide.xml', timeout=2).close()"]
         interval: 3s
         timeout: 3s
         retries: 5
     web:
       depends_on: !override
         guide:
           condition: service_healthy
       environment:
         TZ: America/New_York
         EPG_URL: http://guide:8000/guide.xml
         EPG_REFRESH_URL: ""
         STREAMS_M3U: /custom.m3u
         RECORDINGS_RAI: "0"
         RECORDINGS_TV8: "0"
       volumes:
         - ./data/international/custom.m3u:/custom.m3u:ro
   ```

3. Start the custom instance. The project name gives it a separate data volume, and port `8086` keeps it separate from the default GuidaTV port.

   ```sh
   GUIDATV_PORT=8086 docker compose --env-file data/international/compose.env -p guidatv-custom \
     -f docker-compose.yml -f data/international/compose.yml up -d --build web
   ```

Open `http://127.0.0.1:8086`. To verify that GuidaTV loaded your channels, open `http://127.0.0.1:8086/api/channels`. GuidaTV rereads the source every 20 minutes in this setup. The manual refresh button requires the bundled guide generator's refresh endpoint.

If you already have an XMLTV URL reachable from Docker, set `EPG_URL` to that URL in the override, change `depends_on` to `!override []`, and omit the `guide` service.

## Match streams and schedule recordings

GuidaTV currently matches M3U entries against the same kind of channel IDs used by the Italian catalogue. Give each channel a unique, lowercase ID using only ASCII letters and digits. For example, change `WABC.US` to `wabcus` in the XMLTV `<channel id>` and in every matching `<programme channel>` attribute. Use that same ID in the M3U `tvg-id`.

```m3u
#EXTM3U
#EXTINF:-1 tvg-id="wabcus",ABC 7 New York
http://tuner.example.invalid:5004/auto/v7.1
```

Put the actual HTTP(S) stream URL from your tuner or provider in `data/international/custom.m3u`. If your source generates new listings automatically, apply the same ID substitutions every time. After changing the playlist, restart the custom `web` service to load it immediately. Confirm that your channel has a play button before configuring SMB recordings. Apply the [SMB settings](../README.md#abilitare-le-registrazioni-sul-nas) in `data/international/compose.env` and rerun the same start command.

If your feed has reliable programme types, use `Film` or `Movie` for films and `Serie TV` for series. A genre such as `Drama` alone may describe either a film or a series. Some server-generated dates, the menus, TMDB lookups and the Prime Video integration still use Italian defaults. The browser grid uses the browser's local time zone.

## Connect to Jellyfin

- **Use the GuidaTV recording queue.** Install the [GuidaTV plugin for Jellyfin 12.4](../README.md#plugin-guidatv-per-jellyfin-124), set the shared token in GuidaTV and the plugin's XML configuration, and point `BaseUrl` at your custom GuidaTV instance. Restart Jellyfin and run **Refresh Guide**. The plugin imports channels that GuidaTV has matched to streams. Its distinctive features are scheduling into GuidaTV's queue, archiving to the NAS through GuidaTV, and following films as they appear in the guide. Automatic film matches depend on the guide metadata. The plugin setup uses a local build and manual installation.
- **Use Jellyfin's own recorder.** Add your tuner or M3U and XMLTV sources directly in Jellyfin. You can also use GuidaTV's `/api/livetv/channels.m3u` and `/api/livetv/guide.xml` exports after you've matched the streams. Schedule and manage those recordings in Jellyfin. Choose a single path for each tuner to avoid duplicate channels. [Jellyfin Live TV setup](https://jellyfin.org/docs/general/server/live-tv/setup-guide/)

The examples use the same import and stream matching code as the Italian setup. Guide coverage, playback and recording quality depend on your local source and tuner.
