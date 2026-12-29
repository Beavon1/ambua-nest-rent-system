/**
 * Notification-layer unit tests. No database needed.
 * Run: npm run test:notifications
 *
 * Covers: subscription preference validation (single-room rejection in
 * every spelling), area/unit normalisation, go-live matching, broadcast
 * targeting, STOP/UNSUBSCRIBE keyword parsing, Firebase env config parsing,
 * and the guardrail scanner (M-Pesa Till 9597373, Beavon payment
 * credentials, viewing-fee text are never allowed into outbound copy).
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import {
  broadcastRecipientMatches,
  isPromoStopKeyword,
  listingQualifiesForGoLiveAlert,
  normalizeNotificationAreas,
  normalizeNotificationPlatform,
  normalizeNotificationRole,
  normalizeSubscriberPhone,
  notificationAreaMatches,
  notificationDeskSignature,
  notificationSubscriberMatchesListing,
  validateNotificationPreferences,
} from "../src/lib/notifications/preferences";
import {
  firebaseConfig,
  notificationCopyViolations,
  sanitizeNotificationCopy,
} from "../src/lib/notifications/config";
import {
  buildServiceAccountJwt,
  isInvalidFcmTokenResponse,
} from "../src/lib/notifications/fcm";

test("roles and platforms normalise, everything else falls through empty", () => {
  assert.equal(normalizeNotificationRole("ADMIN"), "admin");
  assert.equal(normalizeNotificationRole(" Scout "), "scout");
  assert.equal(normalizeNotificationRole("tenant"), "tenant");
  assert.equal(normalizeNotificationRole("owner"), "");
  assert.equal(normalizeNotificationRole(42), "");
  assert.equal(normalizeNotificationPlatform("WEB"), "web");
  assert.equal(normalizeNotificationPlatform("Android"), "android");
  assert.equal(normalizeNotificationPlatform("ios"), "");
});

test("subscription preferences reject single-room preferences in every spelling", () => {
  for (const spelling of ["single room", "Single-room", "SINGLE ROOMS", "1 room", "one-room", "bedsitter room", "single"]) {
    const result = validateNotificationPreferences({ role: "tenant", unitTypes: ["bedsitter", spelling] });
    assert.equal(result.ok, false, spelling);
    if (!result.ok) {
      assert.equal(result.code, "SINGLE_ROOM_NOT_SUPPORTED", spelling);
      assert.match(result.error, /Single-room/i);
    }
  }
  // Also rejected when the single-room spelling appears in the AREA list —
  // the caller cannot smuggle it past the unit-type validator.
  const areasResult = validateNotificationPreferences({ preferredAreas: ["single room"], unitTypes: ["1br"] });
  assert.equal(areasResult.ok, false);
});

test("subscription preferences normalise legacy and canonical unit types", () => {
  const result = validateNotificationPreferences({
    role: "scout",
    platform: "web",
    unitTypes: ["bedsitter", "1BR", "2 bedroom", "commercial shop", "STUDIO"],
    preferredAreas: ["kapsoya", "Marura", "all"],
    promoOptIn: true,
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.unitTypes.sort(), ["1BR", "2BR", "BEDSITTER", "SHOP", "STUDIO"]);
    // The "all" sentinel is exclusive — no other labels ride along.
    assert.deepEqual(result.preferredAreas, ["all"]);
    assert.equal(result.promoOptIn, true);
    assert.equal(result.role, "scout");
    assert.equal(result.platform, "web");
  }
});

test("unknown areas are dropped, never invented; free-text maps to canonical labels", () => {
  assert.deepEqual(normalizeNotificationAreas(["Kapsoya", "kapsoya ", "MARURA"]), ["Kapsoya", "Marura"]);
  assert.deepEqual(normalizeNotificationAreas(["Narnia", "Atlantis"]), []);
  assert.deepEqual(normalizeNotificationAreas(["all", "Kapsoya"]), ["all"]);
  assert.deepEqual(normalizeNotificationAreas(["AnyWhere"]), ["all"]);
});

test("subscriber phone normalisation produces canonical 254… numbers", () => {
  assert.equal(normalizeSubscriberPhone("0722712935"), "254722712935");
  assert.equal(normalizeSubscriberPhone("+254 722 712 935"), "254722712935");
  assert.equal(normalizeSubscriberPhone("722712935"), "254722712935");
  assert.equal(normalizeSubscriberPhone("254722712935"), "254722712935");
  assert.equal(normalizeSubscriberPhone("0722"), "");
  assert.equal(normalizeSubscriberPhone(""), "");
  assert.equal(normalizeSubscriberPhone("call me"), "");
});

test("go-live matching: area first, then unit-tag intersection", () => {
  const subscriber = { preferredAreas: ["Kapsoya", "Marura"], unitTypes: ["1BR", "2BR"] };
  assert.equal(notificationSubscriberMatchesListing(subscriber, ["1BR"], "Kapsoya"), true);
  assert.equal(notificationSubscriberMatchesListing(subscriber, ["BEDSITTER"], "Kapsoya"), false);
  assert.equal(notificationSubscriberMatchesListing(subscriber, ["1BR"], "Langas"), false);
  // "all" and empty selections are unconstrained.
  assert.equal(notificationSubscriberMatchesListing({ preferredAreas: ["all"], unitTypes: [] }, ["SHOP"], "Annex"), true);
  assert.equal(notificationSubscriberMatchesListing({ preferredAreas: [], unitTypes: [] }, ["SHOP"], "Annex"), true);
  // Unknown listing areas never match.
  assert.equal(notificationSubscriberMatchesListing({ preferredAreas: ["all"], unitTypes: [] }, ["SHOP"], "Narnia"), false);
  // Single-room listings can never match: no subscriber may hold the tag.
  assert.equal(notificationSubscriberMatchesListing({ preferredAreas: ["all"], unitTypes: [] }, [], "Kapsoya"), true);
  assert.equal(notificationSubscriberMatchesListing({ preferredAreas: ["all"], unitTypes: ["BEDSITTER"] }, ["SINGLE_ROOM"], "Kapsoya"), false);
});

test("notificationAreaMatches honours the all sentinel and empty selection", () => {
  assert.equal(notificationAreaMatches(["all"], "Bahati"), true);
  assert.equal(notificationAreaMatches([], "Bahati"), true);
  assert.equal(notificationAreaMatches(["Bahati"], "Bahati"), true);
  assert.equal(notificationAreaMatches(["Bahati"], "Kapsoya"), false);
});

test("listing go-live eligibility covers bedsitter/1BR/2BR/commercial shop and never single rooms", () => {
  assert.equal(listingQualifiesForGoLiveAlert(["BEDSITTER"]), true);
  assert.equal(listingQualifiesForGoLiveAlert(["1BR"]), true);
  assert.equal(listingQualifiesForGoLiveAlert(["2BR"]), true);
  assert.equal(listingQualifiesForGoLiveAlert(["SHOP"]), true);
  assert.equal(listingQualifiesForGoLiveAlert(["3BR", "OWN_COMPOUND"]), true);
  assert.equal(listingQualifiesForGoLiveAlert([]), false);
  assert.equal(listingQualifiesForGoLiveAlert(["SINGLE_ROOM"]), false);
});

test("broadcast targeting filters by role, area and unit type", () => {
  const filter = { roles: ["tenant"], areas: ["Kapsoya"], unitTypes: ["1BR"] };
  assert.equal(broadcastRecipientMatches({ role: "tenant", preferredAreas: ["Kapsoya"], unitTypes: ["1BR"] }, filter), true);
  assert.equal(broadcastRecipientMatches({ role: "scout", preferredAreas: ["Kapsoya"], unitTypes: ["1BR"] }, filter), false);
  assert.equal(broadcastRecipientMatches({ role: "tenant", preferredAreas: ["Langas"], unitTypes: ["1BR"] }, filter), false);
  assert.equal(broadcastRecipientMatches({ role: "tenant", preferredAreas: ["Langas"], unitTypes: ["BEDSITTER"] }, filter), false);
  // Unconstrained subscribers (no unit-type preference) match any type.
  assert.equal(broadcastRecipientMatches({ role: "tenant", preferredAreas: ["all"], unitTypes: [] }, filter), true);
  // Empty filter roles = everyone.
  assert.equal(broadcastRecipientMatches({ role: "scout", preferredAreas: [], unitTypes: [] }, { roles: [], areas: [], unitTypes: [] }), true);
});

test("STOP / UNSUBSCRIBE keywords parse with punctuation and case; ordinary text never trips", () => {
  for (const keyword of ["STOP", "stop", "Stop.", "UNSUBSCRIBE", "unsubscribe!", "STOP ALL", "CANCEL", "Cancel,", " STOP "]) {
    assert.equal(isPromoStopKeyword(keyword), true, keyword);
  }
  for (const notKeyword of ["stop the music", "unstoppable", "PAUSE", "START", "", "please cancel my viewing"]) {
    assert.equal(isPromoStopKeyword(notKeyword), false, notKeyword);
  }
});

test("desk signature carries the official Ambua Nest Realty line", () => {
  assert.equal(notificationDeskSignature(), "Desk: 0722712935.");
});

test("Firebase env config parses the three service-account variables", () => {
  const full = firebaseConfig({
    FIREBASE_PROJECT_ID: "ambua-nest-realty",
    FIREBASE_CLIENT_EMAIL: "firebase-adminsdk@ambua-nest-realty.iam.gserviceaccount.com",
    FIREBASE_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n",
  });
  assert.equal(full.configured, true);
  assert.equal(full.projectId, "ambua-nest-realty");
  // Literal \n escapes become real newlines so crypto accepts the PEM.
  assert.match(full.privateKey, /\n/);

  const missing = firebaseConfig({ FIREBASE_PROJECT_ID: "ambua-nest-realty" });
  assert.equal(missing.configured, false);
  assert.deepEqual(missing.missing, ["FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY"]);

  const empty = firebaseConfig({});
  assert.equal(empty.configured, false);
});

test("guardrail scanner rejects M-Pesa Till 9597373, Beavon payment credentials and viewing fees", () => {
  const cases: Array<[string, string]> = [
    ["Pay via M-Pesa Till 9597373.", "M-Pesa Till number"],
    ["Till number 9597373", "M-Pesa Till number"],
    ["Send viewing fee before the tour", "Viewing-fee mention"],
    ["Viewing fee is KES 500", "Viewing-fee mention"],
    ["Beavon Atambo payment account 12345", "Personal payment credential"],
    ["Pay to Beavon paybill 522533", "Personal payment credential"],
    ["M-Pesa pay via 9597373", "M-Pesa Till number"],
  ];
  for (const [text, label] of cases) {
    const violations = notificationCopyViolations(text);
    assert.equal(violations.length > 0, true, `${label}: ${text}`);
  }
  // Ordinary listing copy passes clean.
  assert.deepEqual(notificationCopyViolations("New 1-bedroom unit in Kapsoya at KES 12,000/month. Desk: 0722712935."), []);
});

test("sanitizer strips forbidden segments as defence in depth", () => {
  const cleaned = sanitizeNotificationCopy("New bedsitter in Langas. Pay via M-Pesa Till 9597373. Desk: 0722712935.");
  assert.equal(cleaned.includes("9597373"), false);
  assert.equal(cleaned.includes("Desk: 0722712935."), true);
  const noFee = sanitizeNotificationCopy("Great unit. Viewing fee applies on arrival.");
  assert.equal(noFee.toLowerCase().includes("viewing fee"), false);
});

test("FCM service-account JWT is RS256-signed with the FCM messaging scope", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const jwt = buildServiceAccountJwt(
    { clientEmail: "firebase-adminsdk@ambua-nest-realty.iam.gserviceaccount.com", privateKey: pem },
    1_800_000_000
  );
  const [header, claims, signature] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "RS256", typ: "JWT" });
  const body = JSON.parse(Buffer.from(claims, "base64url").toString());
  assert.equal(body.iss, "firebase-adminsdk@ambua-nest-realty.iam.gserviceaccount.com");
  assert.equal(body.scope, "https://www.googleapis.com/auth/firebase.messaging");
  assert.equal(body.aud, "https://oauth2.googleapis.com/token");
  assert.equal(body.exp - body.iat, 3600);
  assert.equal(
    verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, "base64url")),
    true
  );
});

test("FCM dead-token responses are flagged for cleanup; other failures are not", () => {
  const unregistered = {
    error: { status: "NOT_FOUND", message: "Requested entity was not found.", details: [{ errorCode: "UNREGISTERED" }] },
  };
  assert.equal(isInvalidFcmTokenResponse(404, unregistered), true);
  assert.equal(isInvalidFcmTokenResponse(404, { error: { status: "NOT_FOUND" } }), true);
  const badToken = { error: { status: "INVALID_ARGUMENT", message: "The registration token is not a valid FCM registration token" } };
  assert.equal(isInvalidFcmTokenResponse(400, badToken), true);
  assert.equal(isInvalidFcmTokenResponse(500, { error: { status: "INTERNAL" } }), false);
  assert.equal(isInvalidFcmTokenResponse(401, { error: { status: "UNAUTHENTICATED" } }), false);
  assert.equal(isInvalidFcmTokenResponse(400, { error: { status: "INVALID_ARGUMENT", message: "Invalid JSON payload" } }), false);
  assert.equal(isInvalidFcmTokenResponse(503, null), false);
});
