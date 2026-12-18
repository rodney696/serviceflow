/**
 * Provider-neutral network technology catalog.
 *
 * This module deliberately does not install binaries, create tunnels, alter routes,
 * open firewall ports, or generate credentials. It is the safe foundation for a
 * later server-side provider adapter and administrator UI.
 */

const TECHNOLOGIES = Object.freeze([
  Object.freeze({
    id: "wireguard",
    category: "vpn",
    name: "WireGuard",
    status: "planned",
    priority: 1,
    description: "Lightweight Layer-3 VPN tunnel.",
    capabilities: Object.freeze(["device_enrollment", "device_revocation", "peer_status"]),
    requiresNativeClient: true
  }),
  Object.freeze({
    id: "openvpn",
    category: "vpn",
    name: "OpenVPN",
    status: "catalog_only",
    priority: 2,
    description: "VPN compatibility for existing corporate installations.",
    capabilities: Object.freeze(["device_enrollment", "device_revocation"]),
    requiresNativeClient: true
  }),
  Object.freeze({
    id: "ikev2_ipsec",
    category: "vpn",
    name: "IKEv2/IPsec",
    status: "catalog_only",
    priority: 3,
    description: "Standards-based enterprise VPN connectivity.",
    capabilities: Object.freeze(["device_enrollment", "device_revocation"]),
    requiresNativeClient: true
  }),
  Object.freeze({
    id: "amneziawg",
    category: "vpn",
    name: "AmneziaWG",
    status: "catalog_only",
    priority: 4,
    description: "A distinct WireGuard-derived implementation profile.",
    capabilities: Object.freeze(["device_enrollment", "device_revocation"]),
    requiresNativeClient: true
  }),
  Object.freeze({
    id: "xray_vless",
    category: "proxy",
    name: "Xray / VLESS",
    status: "catalog_only",
    priority: 5,
    description: "Proxy gateway transport; not a general-purpose Layer-3 VPN.",
    capabilities: Object.freeze(["profile_delivery", "profile_revocation"]),
    requiresNativeClient: true
  }),
  Object.freeze({
    id: "xray_trojan",
    category: "proxy",
    name: "Xray / Trojan",
    status: "catalog_only",
    priority: 6,
    description: "Proxy gateway transport; not a general-purpose Layer-3 VPN.",
    capabilities: Object.freeze(["profile_delivery", "profile_revocation"]),
    requiresNativeClient: true
  }),
  Object.freeze({
    id: "hysteria2",
    category: "proxy",
    name: "Hysteria2",
    status: "catalog_only",
    priority: 7,
    description: "QUIC-based proxy transport; not a general-purpose Layer-3 VPN.",
    capabilities: Object.freeze(["profile_delivery", "profile_revocation"]),
    requiresNativeClient: true
  })
]);

const ADAPTER_METHODS = Object.freeze([
  "getHealth",
  "listDevices",
  "enrollDevice",
  "revokeDevice"
]);

export function listNetworkTechnologies({ category } = {}) {
  return TECHNOLOGIES
    .filter(item => !category || item.category === category)
    .map(item => ({ ...item, capabilities: [...item.capabilities] }));
}

export function getNetworkTechnology(id) {
  const item = TECHNOLOGIES.find(entry => entry.id === id);
  return item ? { ...item, capabilities: [...item.capabilities] } : null;
}

/**
 * Register operational adapters independently from the technology catalog.
 * An adapter is only usable when all lifecycle methods are implemented.
 */
export function createNetworkProviderRegistry(adapters = []) {
  const registered = new Map();

  for (const adapter of adapters) {
    if (!adapter || typeof adapter.id !== "string" || !getNetworkTechnology(adapter.id)) {
      throw new TypeError("Unknown network provider adapter");
    }
    if (registered.has(adapter.id)) {
      throw new TypeError(`Duplicate network provider adapter: ${adapter.id}`);
    }
    for (const method of ADAPTER_METHODS) {
      if (typeof adapter[method] !== "function") {
        throw new TypeError(`Network provider ${adapter.id} is missing ${method}`);
      }
    }
    if (!["ready", "starting", "degraded", "unavailable"].includes(adapter.status)) {
      throw new TypeError(`Network provider ${adapter.id} must declare a valid status`);
    }
    registered.set(adapter.id, Object.freeze({ ...adapter }));
  }

  return Object.freeze({
    list() {
      return listNetworkTechnologies().map(item => ({
        ...item,
        operational: registered.get(item.id)?.status === "ready",
        providerStatus: registered.get(item.id)?.status || "not_configured"
      }));
    },
    get(id) {
      return registered.get(id) || null;
    },
    has(id) {
      return registered.has(id);
    }
  });
}
