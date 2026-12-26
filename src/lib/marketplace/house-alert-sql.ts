import { sql, type SQLWrapper } from "drizzle-orm";
import type { HouseAlertChannel } from "./house-alerts";

/** Bind the whole channel list as one PostgreSQL text[] parameter, never a row expression. */
export function houseAlertChannelUnion(column: SQLWrapper, channels: readonly HouseAlertChannel[]) {
  return sql`ARRAY(SELECT channel FROM unnest(${column} || ${sql.param([...channels])}::text[]) AS channel
    GROUP BY channel ORDER BY array_position(ARRAY['web_push','whatsapp','sms']::text[], channel) NULLS LAST, channel)`;
}
