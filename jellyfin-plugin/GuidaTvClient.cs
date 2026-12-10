using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;

namespace GuidaTV.Jellyfin;

public sealed class GuidaTvClient(IHttpClientFactory clients)
{
    internal GuidaTvConfiguration Settings => Plugin.Instance.Configuration;

    internal Uri Url(string relative)
    {
        if (!Uri.TryCreate(Settings.BaseUrl.TrimEnd('/') + "/", UriKind.Absolute, out var address) ||
            address.Scheme is not ("http" or "https") || !string.IsNullOrEmpty(address.UserInfo) ||
            !string.IsNullOrEmpty(address.Query) || !string.IsNullOrEmpty(address.Fragment))
        {
            throw new InvalidOperationException("Indirizzo GuidaTV non configurato.");
        }
        return new Uri(address, relative);
    }

    internal async Task<T> Request<T>(HttpMethod method, string path, CancellationToken cancellationToken,
        params (string Name, string? Value)[] parameters)
    {
        var query = string.Join("&", parameters.Where(entry => entry.Value is not null).Select(entry =>
            Uri.EscapeDataString(entry.Name) + "=" + Uri.EscapeDataString(entry.Value!)));
        using var request = new HttpRequestMessage(method, Url("api/livetv/backend/" + path + "?" + query));
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", Settings.Token);
        using var client = clients.CreateClient("GuidaTV");
        using var response = await client.SendAsync(request, cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            var error = await response.Content.ReadFromJsonAsync<BackendError>(cancellationToken);
            var message = error?.Error ?? "GuidaTV non ha completato la richiesta.";
            if (response.StatusCode is HttpStatusCode.BadRequest or HttpStatusCode.Conflict)
            {
                throw new ArgumentException(message);
            }
            throw new InvalidOperationException(message);
        }
        return await response.Content.ReadFromJsonAsync<T>(cancellationToken)
            ?? throw new InvalidOperationException("Risposta GuidaTV vuota.");
    }

    private sealed record BackendError(string Error);
}
