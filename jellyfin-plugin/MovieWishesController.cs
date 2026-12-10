using System.Globalization;
using System.Text.Json;
using MediaBrowser.Common.Api;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace GuidaTV.Jellyfin;

[ApiController]
[Authorize(Policy = Policies.LiveTvManagement)]
[Route("GuidaTV/Wishes")]
public sealed class MovieWishesController(GuidaTvClient client) : ControllerBase
{
    [HttpGet]
    public Task<JsonElement> Get(CancellationToken cancellationToken)
        => client.Request<JsonElement>(HttpMethod.Get, "wishes", cancellationToken);

    [HttpGet("Search")]
    public Task<JsonElement> Search([FromQuery] string q, CancellationToken cancellationToken)
        => client.Request<JsonElement>(HttpMethod.Get, "wish-search", cancellationToken, ("q", q));

    [HttpGet("Match")]
    public Task<JsonElement> Match([FromQuery] string title, [FromQuery] int? year, CancellationToken cancellationToken)
        => client.Request<JsonElement>(HttpMethod.Get, "wish-match", cancellationToken, ("title", title),
            ("year", year?.ToString(CultureInfo.InvariantCulture)));

    [HttpPost]
    public async Task<IActionResult> Add([FromBody] MovieWishRequest wish, CancellationToken cancellationToken)
    {
        try
        {
            var result = await client.Request<JsonElement>(HttpMethod.Post, "wishes", cancellationToken,
                ("tmdb", wish.Tmdb?.ToString(CultureInfo.InvariantCulture)), ("title", wish.Title),
                ("year", wish.Year?.ToString(CultureInfo.InvariantCulture)), ("titleOnly", wish.TitleOnly ? "1" : "0"));
            return Ok(result);
        }
        catch (ArgumentException error)
        {
            return BadRequest(new { error = error.Message });
        }
    }

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Remove(Guid id, CancellationToken cancellationToken)
    {
        await client.Request<JsonElement>(HttpMethod.Delete, "wishes", cancellationToken, ("id", id.ToString("D")));
        return NoContent();
    }

    public sealed record MovieWishRequest(long? Tmdb, string? Title, int? Year, bool TitleOnly);
}
