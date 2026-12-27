/**
 * Public "Book Viewing" flow — unit tests. No database needed.
 * Run: npm run test:viewing-bookings
 *
 * Covers: Kenyan 07…/01… mobile validation, booking-input validation,
 * the 48-hour expiry, primary-vs-backup classification, single-room
 * exclusion, and the scout alert copy (listing + client contact, desk line,
 * and never any M-Pesa Till / viewing-fee collection).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  VIEWING_BOOKING_DESK_PHONE,
  VIEWING_BOOKING_TTL_MS,
  buildViewingFollowUpMessage,
  buildViewingWhatsAppUrl,
  classifyViewingBooking,
  isActiveViewingBookingAt,
  isSingleRoomListing,
  isValidViewingPhone,
  normalizeViewingPhone,
  validateViewingBookingInput,
  viewingBookingAlertText,
  viewingBookingExpiresAt,
  viewingBookingHoursLeft,
  viewingBookingPushPayload,
  viewingTelHref,
} from "../src/lib/marketplace/viewing-bookings";

const listing = { listingCode: "ANR-ELD-042", title: "2 Bedroom in Kapsoya", eldoretArea: "Kapsoya", monthlyRentKes: 18000 };
const booking = {
  id: "vbkg_1",
  listingCode: "ANR-ELD-042",
  clientName: "Faith Moraa",
  clientPhone: "254712345678",
  preferredDayTime: "Tomorrow 10am",
  isBackup: false,
};

test("Kenyan mobile validation accepts 07… and 01… in every common spelling", () => {
  for (const raw of ["0712 345 678", "0712345678", "0112345678", "+254712345678", "254112345678", "712345678", "01 1234 5678"]) {
    assert.equal(isValidViewingPhone(raw), true, raw);
  }
  assert.equal(normalizeViewingPhone("0712 345 678"), "254712345678");
  assert.equal(normalizeViewingPhone("+254 112 345 678"), "254112345678");
});

test("Kenyan mobile validation rejects landlines, short and foreign numbers", () => {
  for (const raw of ["0612345678", "07123456", "07123456789", "+12025550123", "0722", "", "phone me"]) {
    assert.equal(isValidViewingPhone(raw), false, raw);
    assert.equal(normalizeViewingPhone(raw), "");
  }
});

test("booking input requires a name and a valid mobile; preferred day/time stays optional", () => {
  const ok = validateViewingBookingInput({ clientName: "  Faith   Moraa ", clientPhone: "0712 345 678", preferredDayTime: " Saturday 9am " });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.clientName, "Faith Moraa");
    assert.equal(ok.value.clientPhone, "254712345678");
    assert.equal(ok.value.preferredDayTime, "Saturday 9am");
  }
  const noWhen = validateViewingBookingInput({ clientName: "Faith", clientPhone: "0112345678" });
  assert.equal(noWhen.ok, true);
  if (noWhen.ok) assert.equal(noWhen.value.preferredDayTime, "");

  const noName = validateViewingBookingInput({ clientName: " ", clientPhone: "0712345678" });
  assert.equal(noName.ok, false);
  if (!noName.ok) assert.equal(noName.field, "clientName");

  const badPhone = validateViewingBookingInput({ clientName: "Faith", clientPhone: "0612345678" });
  assert.equal(badPhone.ok, false);
  if (!badPhone.ok) assert.equal(badPhone.field, "clientPhone");
});

test("uncompleted bookings expire exactly 48 hours after they are made", () => {
  const created = new Date("2026-12-27T08:00:00.000Z");
  assert.equal(viewingBookingExpiresAt(created).getTime() - created.getTime(), VIEWING_BOOKING_TTL_MS);
  assert.equal(VIEWING_BOOKING_TTL_MS, 48 * 60 * 60 * 1000);

  const expires = viewingBookingExpiresAt(created);
  assert.equal(isActiveViewingBookingAt("pending", expires, new Date(created.getTime() + 47 * 3_600_000)), true);
  assert.equal(isActiveViewingBookingAt("pending", expires, new Date(created.getTime() + 48 * 3_600_000)), false);
  assert.equal(isActiveViewingBookingAt("confirmed", expires, new Date(created.getTime() + 49 * 3_600_000)), false);
  // Completed/cancelled bookings never hold the flag, even before expiry.
  for (const status of ["viewed", "cancelled", "expired"]) {
    assert.equal(isActiveViewingBookingAt(status, expires, created), false, status);
  }
  assert.equal(viewingBookingHoursLeft(expires, created), 48);
});

test("first active booking is the primary hold; later different-phone bookings are backup", () => {
  assert.deepEqual(classifyViewingBooking(0), { isBackup: false });
  assert.deepEqual(classifyViewingBooking(1), { isBackup: true });
  assert.deepEqual(classifyViewingBooking(3), { isBackup: true });
});

test("single-room listings are never bookable", () => {
  assert.equal(isSingleRoomListing("single_room"), true);
  assert.equal(isSingleRoomListing("bedsitter", "SINGLE_ROOM"), true);
  assert.equal(isSingleRoomListing("1br"), false);
  assert.equal(isSingleRoomListing("bedsitter", "BEDSITTER"), false);
});

test("portal follow-up links are one-tap call + prefilled WhatsApp (desk intact, no Till)", () => {
  assert.equal(viewingTelHref("0712 345 678"), "tel:+254712345678");
  const message = buildViewingFollowUpMessage(listing, booking);
  assert.match(message, /Hi Faith/);
  assert.match(message, /ANR-ELD-042/);
  assert.match(message, /Tomorrow 10am/);
  const url = buildViewingWhatsAppUrl(booking.clientPhone, message);
  assert.ok(url.startsWith("https://wa.me/254712345678?text="));
  assert.ok(decodeURIComponent(url).includes("0722 712 935"));
  for (const surface of [message, url]) {
    assert.doesNotMatch(surface, /9597373|Till/i);
  }
});

test("scout push + hook copy carries listing and client contact — and no payment details", () => {
  const push = viewingBookingPushPayload({ listing, booking });
  assert.equal(push.data.type, "viewing-booking");
  assert.equal(push.data.url, "/scout");
  assert.match(push.body, /ANR-ELD-042/);
  assert.match(push.body, /Kapsoya/);
  assert.match(push.body, /Faith Moraa/);
  assert.match(push.body, /254712345678/);
  assert.match(push.body, /Tomorrow 10am/);

  const adminPush = viewingBookingPushPayload({ listing, booking, toScout: false });
  assert.equal(adminPush.data.url, "/marketplace/admin");

  const text = viewingBookingAlertText(listing, booking, "https://portal.ambuanestrealty.co.ke/scout");
  assert.match(text, /ANR-ELD-042/);
  assert.match(text, new RegExp(VIEWING_BOOKING_DESK_PHONE.replace("+", "\\+")));
  for (const surface of [push.title, push.body, text]) {
    assert.doesNotMatch(surface, /9597373|M-Pesa|Till/i);
  }
});
