// Verified legacy accounts use the same phone-confirmed, one-time recovery
// handler. The purpose field distinguishes set_password from a normal reset.
export { POST } from "../reset-password/route";

export const dynamic = "force-dynamic";
