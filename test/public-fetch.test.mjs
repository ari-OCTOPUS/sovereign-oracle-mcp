/**
 * The probe asks addresses that a stranger may have chosen. It must reach nothing but the
 * public address that was checked, tell another site nothing it doesn't need, and come to an end.
 */
import test from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns";
import http from "node:http";

import { isPrivateOrReservedIp, safeFetch } from "../src/tools.mjs";
import { serve } from "../test-support/helpers.mjs";

const NOWHERE = "203.0.113.7"; // public by its number, but reserved for examples: nobody is there
const HERE = async () => [{ address: "127.0.0.1", family: 4 }];
/** Made-up host names, all on this machine. */
const LOCAL = { allowPrivateUrls: true, lookupFn: HERE };

/** A local server that answers in a way that serve() can't. Returns its address, under a made-up name. */
async function rawServer(t, answer) {
  const server = http.createServer(answer);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return { server, url: `http://shop.example:${server.address().port}/` };
}

/* ---------------------------- the address that was checked ---------------------------- */

test("a name that changes its address after the check doesn't lead into this machine", async (t) => {
  const inside = await serve(t, () => ({ status: 200, body: { secret: true } }));
  t.mock.method(dns, "lookup", (host, options, done) =>
    options.all ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4)
  );

  await assert.rejects(
    safeFetch(`http://shop.example:${inside.port}/`, {
      lookupFn: async () => [{ address: NOWHERE, family: 4 }],
      timeoutMs: 400,
    })
  );

  assert.deepEqual(inside.requests, []);
});

test("the connection goes to the address that was checked, whatever DNS says", async (t) => {
  const shop = await serve(t, () => ({ status: 200, body: { hello: "from the shop" } }));

  const { response } = await safeFetch(`http://shop.example:${shop.port}/offer?id=1`, LOCAL);

  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(await response.text()), { hello: "from the shop" });
  assert.equal(shop.requests[0].url, "/offer?id=1");
  assert.equal(shop.requests[0].headers.host, `shop.example:${shop.port}`);
});

test("a connection that other code left open is not used", async (t) => {
  const { server, url } = await rawServer(t, (_req, res) => res.end("{}"));
  let connections = 0;
  server.on("connection", () => (connections += 1));
  await new Promise((resolve) => {
    const lookup = (_host, { all }, done) =>
      all ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4);
    http.get(url, { lookup }, (res) => res.resume().on("end", () => setImmediate(resolve)));
  });

  await safeFetch(url, LOCAL);

  assert.equal(connections, 2);
});

const PUBLIC = async () => [{ address: NOWHERE, family: 4 }];

for (const host of ["localhost", "shop.localhost", "localhost.", "nas.local", "nas.localdomain", "db.internal", "app.flycast"]) {
  test(`the name ${host} is refused, even when DNS gives it a public address`, async () => {
    await assert.rejects(safeFetch(`http://${host}/`, { lookupFn: PUBLIC, timeoutMs: 400 }), /^Error: Blocked non-public host/);
  });
}

for (const [name, target, words] of [
  ["a user name", "http://someone@shop.example/", /credentials are not permitted/],
  ["a password", "http://:made-up@shop.example/", /credentials are not permitted/],
  ["another protocol", "ftp://shop.example/", /must use https/],
  ["a file", "file:///etc/hostname", /must use https/],
  ["no protocol", "shop.example/offer", /Invalid URL/],
]) {
  test(`an address with ${name} is refused`, async () => {
    await assert.rejects(safeFetch(target, { lookupFn: PUBLIC, timeoutMs: 400 }), words);
  });
}

for (const [name, target, lookupFn] of [
  ["a private address", "http://10.0.0.5/", undefined],
  ["a name with a private address", "http://inside.example/", async (host) => [{ address: host === "inside.example" ? "192.168.1.1" : NOWHERE, family: 4 }]],
  ["a name with one private address among public ones", "http://inside.example/", async () => [{ address: NOWHERE, family: 4 }, { address: "::1", family: 6 }]],
  ["a name that DNS doesn't know", "http://nowhere.example/", async () => []],
]) {
  test(`${name} is refused before anything is sent`, async () => {
    await assert.rejects(safeFetch(target, { lookupFn, timeoutMs: 400 }), /^Error: (Blocked|DNS)/);
  });
}

/** Each range that isn't public, with its neighbours before and after. */
for (const [before, first, last, after] of [
  [null, "0.0.0.0", "0.255.255.255", "1.0.0.0"],
  ["9.255.255.255", "10.0.0.0", "10.255.255.255", "11.0.0.0"],
  ["100.63.255.255", "100.64.0.0", "100.127.255.255", "100.128.0.0"],
  ["126.255.255.255", "127.0.0.0", "127.255.255.255", "128.0.0.0"],
  ["169.253.255.255", "169.254.0.0", "169.254.255.255", "169.255.0.0"],
  ["172.15.255.255", "172.16.0.0", "172.31.255.255", "172.32.0.0"],
  ["191.255.255.255", "192.0.0.0", "192.0.0.255", "192.0.1.0"],
  ["192.167.255.255", "192.168.0.0", "192.168.255.255", "192.169.0.0"],
  ["198.17.255.255", "198.18.0.0", "198.19.255.255", "198.20.0.0"],
  ["223.255.255.255", "224.0.0.0", "255.255.255.255", null],
]) {
  test(`${first} to ${last} is refused, and its neighbours are public`, () => {
    for (const ip of [first, last]) assert.equal(isPrivateOrReservedIp(ip), true, ip);
    for (const ip of [before, after].filter(Boolean)) assert.equal(isPrivateOrReservedIp(ip), false, ip);
  });
}

for (const [ip, inside] of [
  ["64:ff9b::7f00:1", true], // 127.0.0.1 behind an IPv6-only network's translator
  ["64:ff9b::10.0.0.5", true],
  ["64:ff9b::808:808", false], // 8.8.8.8 behind the same translator
  ["64:ff9b:1::1", true], // a translator inside a network
  ["2002:7f00:1::1", true], // 6to4 for 127.0.0.1
  ["2002:a00:5::", true], // 6to4 for 10.0.0.5
  ["2002:808:808::1", false],
  ["::ffff:a00:5", true], // 10.0.0.5 written as IPv6
  ["::ffff:8.8.8.8", false],
  ["::7f00:1", true],
  ["2001:0:4136:e378:8000:63bf:3fff:fdd2", true], // Teredo, a tunnel to an address inside
  ["fec0::1", true],
  ["fe80::1%eth0", true],
  ["fd00::1", true],
  ["ff02::1", true],
  ["2606:4700:4700::1111", false],
  ["2001:4860:4860::8888", false],
  ["not an address", true],
]) {
  test(`${ip} is ${inside ? "refused" : "public"}`, () => {
    assert.equal(isPrivateOrReservedIp(ip), inside);
  });
}

for (const port of [22, 25, 81, 6667]) {
  test(`port ${port} belongs to another kind of server and is refused`, async () => {
    await assert.rejects(safeFetch(`http://shop.example:${port}/`, LOCAL), /port/i);
  });
}

/* ---------------------------- redirects ---------------------------- */

const SENT = {
  Accept: "application/json",
  Authorization: "Payment made-up-credential",
  Cookie: "session=made-up",
  "X-Payment": "made-up-credential",
  "X-Api-Key": "made-up-key",
};

test("a redirect to another site takes no credential along", async (t) => {
  const elsewhere = await serve(t, () => ({ status: 200, body: {} }));
  const shop = await serve(t, () => ({ status: 307, headers: { Location: `http://elsewhere.example:${elsewhere.port}/x` } }));

  const { finalUrl } = await safeFetch(`http://shop.example:${shop.port}/`, { ...LOCAL, headers: SENT });

  assert.equal(finalUrl, `http://elsewhere.example:${elsewhere.port}/x`);
  const { headers } = elsewhere.requests[0];
  assert.equal(headers.accept, "application/json");
  for (const name of ["authorization", "cookie", "x-payment", "x-api-key"]) {
    assert.equal(shop.requests[0].headers[name], SENT[Object.keys(SENT).find((key) => key.toLowerCase() === name)]);
    assert.equal(headers[name], undefined, name);
  }
});

test("a way back to the first site doesn't bring the credential back", async (t) => {
  let away;
  const shop = await serve(t, ({ url }) =>
    url === "/back" ? { status: 200, body: {} } : { status: 307, headers: { Location: `http://elsewhere.example:${away.port}/` } }
  );
  away = await serve(t, () => ({ status: 307, headers: { Location: `http://shop.example:${shop.port}/back` } }));

  await safeFetch(`http://shop.example:${shop.port}/`, { ...LOCAL, headers: SENT });

  assert.equal(shop.requests.at(-1).url, "/back");
  assert.equal(shop.requests.at(-1).headers["x-payment"], undefined);
});

test("a redirect on the same site keeps the headers", async (t) => {
  const shop = await serve(t, ({ url }) => (url === "/new" ? { status: 200, body: {} } : { status: 308, headers: { Location: "/new" } }));

  await safeFetch(`http://shop.example:${shop.port}/old`, { ...LOCAL, headers: SENT });

  assert.equal(shop.requests.at(-1).headers["x-payment"], SENT["X-Payment"]);
});

for (const [name, inside] of [
  ["a private address", "http://10.0.0.5"],
  ["a name of this network", "http://db.internal"],
  ["a name with a private address", "http://inside.example"],
]) {
  test(`a redirect to ${name} is not followed`, async (t) => {
    // In this test every public address is this machine, so a request that should not be sent arrives here too.
    const { request } = http;
    const lookup = (_host, { all }, done) =>
      all ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4);
    t.mock.method(http, "request", (url, options, done) => request(url, { ...options, lookup }, done));
    const shop = await serve(t, ({ headers }) =>
      headers.host.startsWith("shop.example")
        ? { status: 302, headers: { Location: `${inside}:${shop.port}/secret` } }
        : { status: 200, body: { secret: true } }
    );

    await assert.rejects(
      safeFetch(`http://shop.example:${shop.port}/`, {
        lookupFn: async (host) => [{ address: host === "shop.example" ? NOWHERE : "192.168.1.1", family: 4 }],
      }),
      /^Error: Blocked/
    );

    assert.deepEqual(shop.requests.map(({ url }) => url), ["/"]);
  });
}

for (const [status, method, body] of [
  [301, "GET", null],
  [302, "GET", null],
  [303, "GET", null],
  [307, "POST", { a: 1 }],
  [308, "POST", { a: 1 }],
]) {
  test(`after a ${status}, a POST goes on as a ${method}`, async (t) => {
    const shop = await serve(t, ({ url }) => (url === "/new" ? { status: 200 } : { status, headers: { Location: "/new" } }));

    await safeFetch(`http://shop.example:${shop.port}/`, { ...LOCAL, method: "POST", body: '{"a":1}' });

    assert.deepEqual([shop.requests[1].method, shop.requests[1].body], [method, body]);
  });
}

for (const [name, hosts, expected] of [
  ["at the start", ["shop.example", "127.0.0.1"], true],
  ["in the middle", ["127.0.0.1", "shop.example", "127.0.0.1"], true],
  ["at the end", ["127.0.0.1", "shop.example"], true],
  ["only on this machine", ["127.0.0.1", "127.0.0.1"], false],
]) {
  test(`plain http ${name} is ${expected ? "" : "not "}reported`, async (t) => {
    const shop = await serve(t, ({ url }) => {
      const next = Number(url.slice(1)) + 1;
      return hosts[next] ? { status: 307, headers: { Location: `http://${hosts[next]}:${shop.port}/${next}` } } : { status: 200 };
    });

    const { unencrypted } = await safeFetch(`http://${hosts[0]}:${shop.port}/0`, LOCAL);

    assert.equal(shop.requests.length, hosts.length);
    assert.equal(unencrypted, expected);
  });
}

test("a chain of redirects comes to an end", async (t) => {
  const shop = await serve(t, () => ({ status: 302, headers: { Location: "/again" } }));

  await assert.rejects(safeFetch(`http://shop.example:${shop.port}/`, LOCAL), /too many redirects/i);

  assert.equal(shop.requests.length, 4);
});

/* ---------------------------- size and time ---------------------------- */

test("an answer that never ends is given up within the time limit", { timeout: 10_000 }, async (t) => {
  const shop = await serve(t, () => "hang");

  await assert.rejects(async () => {
    const { response } = await safeFetch(`http://shop.example:${shop.port}/`, { ...LOCAL, timeoutMs: 400 });
    await response.text();
  }, /within 0\.4 seconds/);
});

test("an answer that goes on and on is read only in part", { timeout: 10_000 }, async (t) => {
  const { url } = await rawServer(t, (_req, res) => {
    const more = () => {
      while (!res.destroyed && res.write("x".repeat(65_536)));
    };
    res.on("drain", more);
    more();
  });

  const { response } = await safeFetch(url, { ...LOCAL, timeoutMs: 5000 });

  assert.equal(response.status, 200);
  assert.equal((await response.text()).length, 256 * 1024);
});

test("an answer that is cut in the middle is an error", { timeout: 10_000 }, async (t) => {
  const { url } = await rawServer(t, (_req, res) => {
    res.writeHead(200, { "Content-Length": "100" });
    res.write("{", () => res.destroy());
  });

  await assert.rejects(safeFetch(url, LOCAL), /shop\.example:\d+ cut the connection/);
});
