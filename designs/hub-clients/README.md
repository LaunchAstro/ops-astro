# Clients, from the Hub mockup (chosen direction, not copied)

The owner's reference for the client system: the Hub mockup's agency clients
screen (`agency/clients/` in the frozen `LaunchAstro/dashboard-mockups`
repository). It shows the clients table (client, contact, tags, services, last
contacted, monthly value, attention and response counts, filters, New
client), the side client list with its search and counts, the client card
(industry and package, website, Portal, Projects and Docs tiles, Next up,
type, package, services, client since, contact chips, activity), and the full
client workspace opened from the name.

- Decision: [OD-16](../../docs/current-decisions.md#od-16-the-client-system-follows-the-hub-mockup-10-december)
- Tickets: #2924 (stage 1 spec), #2928, #2929, #2930, #2932, #2933, #2934,
  #2935, #2936, #2937
- Status: chosen direction (the mockup's look is canonical for the client
  screens); stage 1 is a cut of it

## Why it is not copied here

The mockup is not self-contained (it loads about 3 MB of shared scripts,
styles and photos) and its data files hold a snapshot of a real client's
figures and team photos. Neither belongs in a public repository. Open it from
its own repository.
