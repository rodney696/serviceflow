import test from "node:test";
import assert from "node:assert/strict";
import {
  createNetworkProviderRegistry,
  getNetworkTechnology,
  listNetworkTechnologies
} from "../src/network-providers.js";

test("catalog distinguishes VPN protocols from proxy transports", () => {
  assert.equal(getNetworkTechnology("wireguard").category, "vpn");
  assert.equal(getNetworkTechnology("openvpn").category, "vpn");
  assert.equal(getNetworkTechnology("xray_vless").category, "proxy");
  assert.equal(getNetworkTechnology("hysteria2").category, "proxy");
});

test("catalog filters technologies by category without exposing mutable internals", () => {
  const vpn = listNetworkTechnologies({ category: "vpn" });
  assert.ok(vpn.length >= 3);
  assert.ok(vpn.every(item => item.category === "vpn"));
  vpn[0].capabilities.push("unexpected");
  assert.equal(getNetworkTechnology("wireguard").capabilities.includes("unexpected"), false);
});

test("unknown technology returns null", () => {
  assert.equal(getNetworkTechnology("made_up"), null);
});

test("registry marks catalog entries as non-operational until an adapter is registered", () => {
  const registry = createNetworkProviderRegistry();
  assert.equal(registry.has("wireguard"), false);
  assert.equal(registry.list().find(item => item.id === "wireguard").operational, false);
});

test("registry accepts a complete adapter and exposes its lifecycle methods", async () => {
  const adapter = {
    id: "wireguard",
    status: "ready",
    async getHealth() { return { status: "ok" }; },
    async listDevices() { return []; },
    async enrollDevice() { return { status: "not_implemented" }; },
    async revokeDevice() { return { status: "not_implemented" }; }
  };
  const registry = createNetworkProviderRegistry([adapter]);
  assert.equal(registry.has("wireguard"), true);
  assert.deepEqual(await registry.get("wireguard").getHealth(), { status: "ok" });
  assert.equal(registry.list().find(item => item.id === "wireguard").operational, true);
});

test("registry rejects incomplete, unknown, and duplicate adapters", () => {
  assert.throws(() => createNetworkProviderRegistry([{ id: "wireguard" }]), /missing getHealth/);
  assert.throws(() => createNetworkProviderRegistry([{ id: "unknown" }]), /Unknown network provider/);
  const adapter = {
    id: "wireguard", status: "ready",
    getHealth() {}, listDevices() {}, enrollDevice() {}, revokeDevice() {}
  };
  assert.throws(() => createNetworkProviderRegistry([adapter, adapter]), /Duplicate network provider/);
});


test("registry does not report a configured but unhealthy provider as operational", () => {
  const adapter = {
    id: "wireguard",
    status: "starting",
    getHealth() {}, listDevices() {}, enrollDevice() {}, revokeDevice() {}
  };
  const registry = createNetworkProviderRegistry([adapter]);
  const item = registry.list().find(entry => entry.id === "wireguard");
  assert.equal(item.operational, false);
  assert.equal(item.providerStatus, "starting");
});

test("registry requires an explicit provider health status", () => {
  const adapter = {
    id: "wireguard",
    getHealth() {}, listDevices() {}, enrollDevice() {}, revokeDevice() {}
  };
  assert.throws(() => createNetworkProviderRegistry([adapter]), /must declare a valid status/);
});
