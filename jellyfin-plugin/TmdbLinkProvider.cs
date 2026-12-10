using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Providers;

namespace GuidaTV.Jellyfin;

public sealed class TmdbLinkProvider : IExternalUrlProvider
{
    internal const string Key = "GuidaTvTmdb";
    public string Name => "TMDB";

    internal static Dictionary<string, string> MovieIds(string? id)
        => new() { [Key] = id ?? "search" };

    public IEnumerable<string> GetExternalUrls(BaseItem item)
    {
        if (!item.ProviderIds.TryGetValue(Key, out var value))
        {
            yield break;
        }

        const string tmdb = "https://www.themoviedb.org/";
        if (long.TryParse(value, out var id) && id > 0)
        {
            yield return tmdb + "movie/" + id.ToString(System.Globalization.CultureInfo.InvariantCulture);
        }
        else
        {
            var title = string.IsNullOrWhiteSpace(item.OriginalTitle) ? item.Name : item.OriginalTitle;
            if (!string.IsNullOrWhiteSpace(title))
            {
                yield return tmdb + "search/movie?query=" + Uri.EscapeDataString(title);
            }
        }
    }
}
