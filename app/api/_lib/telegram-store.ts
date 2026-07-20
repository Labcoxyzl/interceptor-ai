import { getSupabaseAdminClient } from "@/app/api/_lib/supabase-server";

export type TelegramRegistration = {
  chatId: string;
  protectedNumber: string;
  chatType: string;
  username?: string;
  firstName?: string;
  updatedAt: string;
};

export type PendingTelegramSetup = {
  chatId: string;
  requestedAt: string;
};

const REGISTRATIONS_TABLE = "telegram_registrations";
const PENDING_SETUPS_TABLE = "telegram_pending_setups";

type RegistrationRow = {
  chat_id: string;
  protected_number: string;
  chat_type: string;
  username: string | null;
  first_name: string | null;
  updated_at: string;
};

function mapRegistrationRow(row: RegistrationRow): TelegramRegistration {
  return {
    chatId: row.chat_id,
    protectedNumber: row.protected_number,
    chatType: row.chat_type,
    username: row.username ?? undefined,
    firstName: row.first_name ?? undefined,
    updatedAt: row.updated_at,
  };
}

export async function markTelegramSetupPending(
  chatId: string,
  now = new Date(),
): Promise<PendingTelegramSetup> {
  const requestedAt = now.toISOString();
  const { error } = await getSupabaseAdminClient()
    .from(PENDING_SETUPS_TABLE)
    .upsert({ chat_id: chatId, requested_at: requestedAt }, { onConflict: "chat_id" });

  if (error) {
    throw new Error(`Failed to mark Telegram setup pending: ${error.message}`);
  }

  return { chatId, requestedAt };
}

export async function saveTelegramRegistration(
  registration: Omit<TelegramRegistration, "updatedAt">,
  now = new Date(),
): Promise<TelegramRegistration> {
  const client = getSupabaseAdminClient();
  const updatedAt = now.toISOString();

  const row: RegistrationRow = {
    chat_id: registration.chatId,
    protected_number: registration.protectedNumber,
    chat_type: registration.chatType,
    username: registration.username ?? null,
    first_name: registration.firstName ?? null,
    updated_at: updatedAt,
  };

  const { error: upsertError } = await client
    .from(REGISTRATIONS_TABLE)
    .upsert(row, { onConflict: "chat_id" });

  if (upsertError) {
    throw new Error(`Failed to save Telegram registration: ${upsertError.message}`);
  }

  // Clearing any pending setup is best-effort cleanup; a stale pending row only
  // means a redundant prompt, so we surface the registration regardless.
  const { error: clearError } = await client
    .from(PENDING_SETUPS_TABLE)
    .delete()
    .eq("chat_id", registration.chatId);

  if (clearError) {
    throw new Error(`Failed to clear pending Telegram setup: ${clearError.message}`);
  }

  return mapRegistrationRow(row);
}

export async function getTelegramRegistration(
  chatId: string,
): Promise<TelegramRegistration | null> {
  const { data, error } = await getSupabaseAdminClient()
    .from(REGISTRATIONS_TABLE)
    .select("chat_id, protected_number, chat_type, username, first_name, updated_at")
    .eq("chat_id", chatId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to read Telegram registration: ${error.message}`);
  }

  return data ? mapRegistrationRow(data as RegistrationRow) : null;
}

export async function getTelegramRegistrationByProtectedNumber(
  protectedNumber: string,
): Promise<TelegramRegistration | null> {
  const { data, error } = await getSupabaseAdminClient()
    .from(REGISTRATIONS_TABLE)
    .select("chat_id, protected_number, chat_type, username, first_name, updated_at")
    .eq("protected_number", protectedNumber)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to read Telegram registration: ${error.message}`);
  }

  return data ? mapRegistrationRow(data as RegistrationRow) : null;
}

export async function hasPendingTelegramSetup(chatId: string): Promise<boolean> {
  const { data, error } = await getSupabaseAdminClient()
    .from(PENDING_SETUPS_TABLE)
    .select("chat_id")
    .eq("chat_id", chatId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to read pending Telegram setup: ${error.message}`);
  }

  return Boolean(data);
}
