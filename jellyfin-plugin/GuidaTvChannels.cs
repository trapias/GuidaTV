using System.Globalization;
using MediaBrowser.Controller.Channels;
using MediaBrowser.Controller.Providers;
using MediaBrowser.Model.Channels;
using MediaBrowser.Model.Entities;

namespace GuidaTV.Jellyfin;

public abstract class GuidaTvChannel(GuidaTvClient client) : IChannel, IHasCacheKey
{
    protected GuidaTvClient Client { get; } = client;
    public abstract string Name { get; }
    public abstract string Description { get; }
    public string DataVersion => "1";
    public string HomePageUrl => Client.Settings.BaseUrl;
    public ChannelParentalRating ParentalRating => ChannelParentalRating.GeneralAudience;
    public virtual bool IsEnabledFor(string userId) => !string.IsNullOrWhiteSpace(Client.Settings.Token);
    public string GetCacheKey(string? userId) => DateTime.UtcNow.ToString("yyyyMMddHHmm", CultureInfo.InvariantCulture);
    public IEnumerable<ImageType> GetSupportedChannelImages() => [];
    public Task<DynamicImageResponse> GetChannelImage(ImageType type, CancellationToken cancellationToken)
        => Task.FromResult(new DynamicImageResponse { HasImage = false });

    public InternalChannelFeatures GetChannelFeatures() => new()
    {
        MediaTypes = [ChannelMediaType.Video],
        ContentTypes = [ChannelMediaContentType.Clip, ChannelMediaContentType.Movie],
    };

    protected static DateTime Date(long value) => DateTimeOffset.FromUnixTimeMilliseconds(value).UtcDateTime;
    protected static ChannelItemResult Results(List<ChannelItemInfo> items) => new()
    {
        Items = items,
        TotalRecordCount = items.Count,
    };

    public abstract Task<ChannelItemResult> GetChannelItems(InternalChannelItemQuery query, CancellationToken cancellationToken);
}

public sealed class MovieWishesChannel(GuidaTvClient client) : GuidaTvChannel(client)
{
    public override string Name => "Film da registrare";
    public override string Description => "Film che GuidaTV cerca nel palinsesto e prossimi passaggi da registrare.";

    public override async Task<ChannelItemResult> GetChannelItems(InternalChannelItemQuery query, CancellationToken cancellationToken)
    {
        var root = string.IsNullOrEmpty(query.FolderId);
        if (!root && !Guid.TryParse(query.FolderId, out _))
        {
            return Results([]);
        }

        var wishes = await Client.Request<Wish[]>(HttpMethod.Get, "wishes", cancellationToken);
        if (!root)
        {
            var wish = wishes.FirstOrDefault(wish => wish.Id == query.FolderId);
            return Results(wish?.Candidates.Select(candidate =>
                new ChannelItemInfo
                {
                    Id = FormattableString.Invariant($"{query.FolderId}:{candidate.Channel}:{candidate.S}"),
                    Name = candidate.Name + " · " + ItalianDate(candidate.S) + (candidate.Conflict ? " · In conflitto" : ""),
                    OriginalTitle = wish.Title, Overview = candidate.Description, Type = ChannelItemType.Folder,
                    ProviderIds = TmdbLinkProvider.MovieIds(wish.TmdbId?.ToString(CultureInfo.InvariantCulture)),
                }).ToList() ?? []);
        }

        return Results(wishes.Select(wish =>
        {
            var title = wish.Year is null ? wish.Title : FormattableString.Invariant($"{wish.Title} ({wish.Year})");
            return new ChannelItemInfo
            {
                Id = wish.Id, Name = $"{title} · {State(wish.Status)}", OriginalTitle = wish.Title, ProductionYear = wish.Year,
                Type = ChannelItemType.Folder, ImageUrl = wish.Poster, DateModified = DateTime.UtcNow,
                Overview = wish.Start is long start ? wish.ChannelName + " · " + ItalianDate(start) : State(wish.Status),
                ProviderIds = TmdbLinkProvider.MovieIds(wish.TmdbId?.ToString(CultureInfo.InvariantCulture)),
            };
        }).ToList());
    }

    private static string ItalianDate(long value)
        => TimeZoneInfo.ConvertTimeFromUtc(Date(value), TimeZoneInfo.FindSystemTimeZoneById("Europe/Rome"))
            .ToString("dd/MM HH:mm", CultureInfo.InvariantCulture);

    private static string State(string value) => value switch
    {
        "scheduled" => "Programmato", "review" => "Da confermare",
        "recording" => "In registrazione", "waiting" => "In attesa del NAS", _ => "In ricerca",
    };

    private sealed record Wish(string Id, string Title, int? Year, int? TmdbId, string? Poster, string Status,
        long? Start, string? ChannelName, Candidate[] Candidates);

    private sealed record Candidate(string Channel, string Name, long S, string? Description, bool Conflict);
}
