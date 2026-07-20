import { getSupabaseAdminClient } from "@/app/api/_lib/supabase-server";

export type CaregiverAlertDelivery = {
  conversationId: string;
  chatId: string;
  protectedNumber: string;
  deliveredAt: string;
};

const DELIVERIES_TABLE = "caregiver_alert_deliveries";

type DeliveryRow = {
  conversation_id: string;
  chat_id: string;
  protected_number: string;
  delivered_at: string;
};

function mapDeliveryRow(row: DeliveryRow): CaregiverAlertDelivery {
  return {
    conversationId: row.conversation_id,
    chatId: row.chat_id,
    protectedNumber: row.protected_number,
    deliveredAt: row.delivered_at,
  };
}

export async function getCaregiverAlertDelivery(
  conversationId: string,
): Promise<CaregiverAlertDelivery | null> {
  const { data, error } = await getSupabaseAdminClient()
    .from(DELIVERIES_TABLE)
    .select("conversation_id, chat_id, protected_number, delivered_at")
    .eq("conversation_id", conversationId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to read caregiver alert delivery: ${error.message}`);
  }

  return data ? mapDeliveryRow(data as DeliveryRow) : null;
}

export async function saveCaregiverAlertDelivery(
  delivery: Omit<CaregiverAlertDelivery, "deliveredAt">,
  now = new Date(),
): Promise<CaregiverAlertDelivery> {
  const row: DeliveryRow = {
    conversation_id: delivery.conversationId,
    chat_id: delivery.chatId,
    protected_number: delivery.protectedNumber,
    delivered_at: now.toISOString(),
  };
  const { error } = await getSupabaseAdminClient()
    .from(DELIVERIES_TABLE)
    .upsert(row, { onConflict: "conversation_id" });

  if (error) {
    throw new Error(`Failed to save caregiver alert delivery: ${error.message}`);
  }

  return mapDeliveryRow(row);
}
