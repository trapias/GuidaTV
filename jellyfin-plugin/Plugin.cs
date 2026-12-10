using MediaBrowser.Common.Configuration;
using MediaBrowser.Common.Plugins;
using MediaBrowser.Controller;
using MediaBrowser.Controller.Channels;
using MediaBrowser.Controller.LiveTv;
using MediaBrowser.Controller.Plugins;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Serialization;
using Microsoft.Extensions.DependencyInjection;

namespace GuidaTV.Jellyfin;

public sealed class GuidaTvConfiguration : BasePluginConfiguration
{
    public string BaseUrl { get; set; } = "";
    public string Token { get; set; } = "";
}

public sealed class Plugin : BasePlugin<GuidaTvConfiguration>, IHasWebPages
{
    public Plugin(IApplicationPaths applicationPaths, IXmlSerializer xmlSerializer) : base(applicationPaths, xmlSerializer)
        => Instance = this;

    internal static Plugin Instance { get; private set; } = null!;
    public override string Name => "GuidaTV";
    public override string Description => "Guida italiana, dirette e registrazioni gestite da GuidaTV.";
    public override Guid Id => new("87f3724d-6af4-477c-a9e1-7f956a8862cd");

    public IEnumerable<PluginPageInfo> GetPages() =>
    [
        new() { Name = "guidatvfilms", EmbeddedResourcePath = "GuidaTV.Jellyfin.Web.films.html" },
        new() { Name = "guidatvfilmsjs", EmbeddedResourcePath = "GuidaTV.Jellyfin.Web.films.js" },
        new() { Name = "guidatvfilmsweb", EmbeddedResourcePath = "GuidaTV.Jellyfin.Web.filmsweb.js" },
    ];
}

public sealed class ServiceRegistrator : IPluginServiceRegistrator
{
    public void RegisterServices(IServiceCollection services, IServerApplicationHost applicationHost)
    {
        services.AddHttpClient("GuidaTV", client => client.Timeout = TimeSpan.FromSeconds(15))
            .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
        services.AddSingleton<GuidaTvClient>();
        services.AddSingleton<ILiveTvService, GuidaTvService>();
        services.AddSingleton<IChannel, MovieWishesChannel>();
    }
}
