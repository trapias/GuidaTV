using System.Globalization;
using MediaBrowser.Controller.LiveTv;
using MediaBrowser.Model.Dto;
using MediaBrowser.Model.Entities;
using MediaBrowser.Model.LiveTv;
using MediaBrowser.Model.MediaInfo;

namespace GuidaTV.Jellyfin;

public sealed class GuidaTvService(GuidaTvClient client)
    : ILiveTvService, ISupportsNewTimerIds
{
    public string Name => "GuidaTV";
    public string HomePageUrl => client.Settings.BaseUrl;

    private static DateTime Date(long value) => DateTimeOffset.FromUnixTimeMilliseconds(value).UtcDateTime;
    private static string Time(DateTime value) => new DateTimeOffset(DateTime.SpecifyKind(value, DateTimeKind.Utc))
        .ToUnixTimeMilliseconds().ToString(CultureInfo.InvariantCulture);
    private static string ProgramId(string channel, long start) => FormattableString.Invariant($"{channel}:{start}");
    private static string Minutes(int seconds) => (Math.Clamp(seconds, 0, 3600) / 60).ToString(CultureInfo.InvariantCulture);

    public async Task<IEnumerable<ChannelInfo>> GetChannelsAsync(CancellationToken cancellationToken)
    {
        var channels = await client.Request<Channel[]>(HttpMethod.Get, "channels", cancellationToken);
        return channels.Select(channel => new ChannelInfo
        {
            Id = channel.Id, TunerChannelId = channel.Id, Name = channel.Name,
            Number = channel.Lcn?.ToString(CultureInfo.InvariantCulture), ImageUrl = channel.Logo, ChannelType = ChannelType.TV,
        });
    }

    public async Task<IEnumerable<ProgramInfo>> GetProgramsAsync(
        string channelId, DateTime startDateUtc, DateTime endDateUtc, CancellationToken cancellationToken)
    {
        var programmes = await client.Request<Programme[]>(HttpMethod.Get, "programmes", cancellationToken,
            ("c", channelId), ("from", Time(startDateUtc)), ("to", Time(endDateUtc)));
        return programmes.Select(programme => new ProgramInfo
        {
            Id = ProgramId(channelId, programme.S), ChannelId = channelId, Name = programme.T,
            StartDate = Date(programme.S), EndDate = Date(programme.E),
            Overview = programme.Desc, EpisodeTitle = programme.Sub, ImageUrl = programme.Img,
            Genres = string.IsNullOrWhiteSpace(programme.Cat) ? [] : [programme.Cat],
            IsMovie = programme.Type == "movie", IsSeries = programme.Type == "series",
            IsNews = programme.Type == "news", ProductionYear = programme.ReleaseYear,
            ProviderIds = programme.Type == "movie" ? new() { [TmdbLinkProvider.Key] = programme.TmdbId ?? "search" } : [],
        });
    }

    public Task<MediaSourceInfo> GetChannelStream(string channelId, string streamId, CancellationToken cancellationToken)
        => Task.FromResult(new MediaSourceInfo
        {
            Id = channelId, Path = client.Url("api/live/" + Uri.EscapeDataString(channelId) + ".ts").AbsoluteUri,
            Protocol = MediaProtocol.Http, Container = "mpegts", IsRemote = true,
            IsInfiniteStream = true, RequiresOpening = true, SupportsProbing = true,
            SupportsDirectPlay = false, SupportsDirectStream = true, SupportsTranscoding = true,
        });

    public async Task<List<MediaSourceInfo>> GetChannelStreamMediaSources(string channelId, CancellationToken cancellationToken)
        => [await GetChannelStream(channelId, "", cancellationToken)];

    public Task CloseLiveStream(string id, CancellationToken cancellationToken) => Task.CompletedTask;
    public Task ResetTuner(string id, CancellationToken cancellationToken) => Task.CompletedTask;

    public async Task<SeriesTimerInfo> GetNewTimerDefaultsAsync(CancellationToken cancellationToken, ProgramInfo? program = null)
    {
        var defaults = await client.Request<Padding>(HttpMethod.Get, "defaults", cancellationToken);
        return new SeriesTimerInfo
        {
            PrePaddingSeconds = defaults.Before, PostPaddingSeconds = defaults.After,
            RecordAnyTime = true, RecordAnyChannel = false, RecordNewOnly = false,
            Days = Enum.GetValues<DayOfWeek>().ToList(),
        };
    }

    public async Task<IEnumerable<TimerInfo>> GetTimersAsync(CancellationToken cancellationToken)
    {
        var timers = await client.Request<Timer[]>(HttpMethod.Get, "timers", cancellationToken);
        return timers.Select(timer => new TimerInfo
        {
            Id = timer.Id, ChannelId = timer.Channel, Name = timer.Title, SeriesTimerId = timer.SeriesId,
            ProgramId = timer.Kind == "guide" ? ProgramId(timer.Channel, timer.Start) : null,
            StartDate = Date(timer.Start), EndDate = Date(timer.End),
            PrePaddingSeconds = (int)((timer.Start - timer.CaptureFrom) / 1000),
            PostPaddingSeconds = (int)((timer.CaptureTo - timer.End) / 1000),
            Status = timer.Status == "scheduled" ? RecordingStatus.New : RecordingStatus.InProgress,
        });
    }

    public async Task<string> CreateTimer(TimerInfo info, CancellationToken cancellationToken)
    {
        var manual = string.IsNullOrWhiteSpace(info.ProgramId);
        var timer = await client.Request<Timer>(HttpMethod.Post, "timers", cancellationToken,
            ("c", info.ChannelId), ("s", Time(info.StartDate)), ("e", Time(info.EndDate)),
            ("action", manual ? "manual" : null), ("title", manual ? info.Name : null),
            ("before", Minutes(info.PrePaddingSeconds)), ("after", Minutes(info.PostPaddingSeconds)));
        return timer.Id;
    }

    public async Task CreateTimerAsync(TimerInfo info, CancellationToken cancellationToken)
        => await CreateTimer(info, cancellationToken);

    public async Task UpdateTimerAsync(TimerInfo info, CancellationToken cancellationToken)
    {
        var timers = await client.Request<Timer[]>(HttpMethod.Get, "timers", cancellationToken);
        var current = timers.SingleOrDefault(timer => timer.Id == info.Id)
            ?? throw new ArgumentException("Prenotazione GuidaTV non trovata.");
        var manual = current.Kind == "manual";
        await client.Request<Timer>(HttpMethod.Patch, "timers", cancellationToken, ("id", info.Id),
            ("before", Minutes(info.PrePaddingSeconds)), ("after", Minutes(info.PostPaddingSeconds)),
            ("action", manual ? "manual" : null), ("s", manual ? Time(info.StartDate) : null),
            ("e", manual ? Time(info.EndDate) : null), ("title", manual ? info.Name : null));
    }

    public async Task CancelTimerAsync(string timerId, CancellationToken cancellationToken)
        => await client.Request<Outcome>(HttpMethod.Delete, "timers", cancellationToken, ("id", timerId));

    public async Task<IEnumerable<SeriesTimerInfo>> GetSeriesTimersAsync(CancellationToken cancellationToken)
    {
        var rules = await client.Request<Series[]>(HttpMethod.Get, "timers", cancellationToken, ("view", "series"));
        var defaults = await GetNewTimerDefaultsAsync(cancellationToken);
        return rules.Select(rule => new SeriesTimerInfo
        {
            Id = rule.Id, ChannelId = rule.Channel, Name = rule.Title, RecordAnyTime = true,
            Days = defaults.Days, PrePaddingSeconds = defaults.PrePaddingSeconds, PostPaddingSeconds = defaults.PostPaddingSeconds,
        });
    }

    public async Task<string> CreateSeriesTimer(SeriesTimerInfo info, CancellationToken cancellationToken)
    {
        var rule = await client.Request<Series>(HttpMethod.Post, "timers", cancellationToken,
            ("action", "series"), ("c", info.ChannelId), ("s", Time(info.StartDate)));
        return rule.Id;
    }

    public async Task CreateSeriesTimerAsync(SeriesTimerInfo info, CancellationToken cancellationToken)
        => await CreateSeriesTimer(info, cancellationToken);

    public Task UpdateSeriesTimerAsync(SeriesTimerInfo info, CancellationToken cancellationToken)
        => throw new ArgumentException("GuidaTV segue la serie per titolo e canale con i margini predefiniti. Puoi annullare la regola e crearne una nuova.");

    public async Task CancelSeriesTimerAsync(string timerId, CancellationToken cancellationToken)
        => await client.Request<Outcome>(HttpMethod.Delete, "timers", cancellationToken, ("action", "series"), ("id", timerId));

    private sealed record Outcome(bool Ok);
    private sealed record Channel(string Id, string Name, int? Lcn, string? Logo);
    private sealed record Programme(long S, long E, string T, string? Sub, string? Cat, string? Type, int? ReleaseYear, string? Desc, string? Img, string? TmdbId);
    private sealed record Padding(int Before, int After);
    private sealed record Timer(string Id, string Channel, string Title, string Kind, long Start, long End,
        long CaptureFrom, long CaptureTo, string? SeriesId, string Status);
    private sealed record Series(string Id, string Channel, string Title);
}
