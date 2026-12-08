import { createSupabaseAdminClient } from '@/utils/supabase';

// Readest Cloud AI calls, counted by migration 037's functions: a plan's calls
// a week, from the first call of the week, then the calls of bought packs. A
// request may take several calls.

export interface AICharge {
  /** Null when the week's calls and the packs are used up. */
  callId: number | null;
  cycleStartedAt: string;
}

export const chargeAICall = async (
  userId: string,
  feature: string,
  calls: number,
  planCalls: number,
  packCalls: number,
): Promise<AICharge> => {
  const { data, error } = await createSupabaseAdminClient().rpc('charge_ai_call', {
    p_user_id: userId,
    p_feature: feature,
    p_calls: calls,
    p_plan_calls: planCalls,
    p_pack_calls: packCalls,
  });
  if (error) throw error;
  const row = (data as { call_id: number | null; cycle_started_at: string }[])[0]!;
  return { callId: row.call_id, cycleStartedAt: row.cycle_started_at };
};

/** Records the tokens of a call once its reply has ended. */
export const finishAICall = async (
  callId: number,
  model: string | undefined,
  inputTokens: number | undefined,
  outputTokens: number | undefined,
) => {
  const { error } = await createSupabaseAdminClient().rpc('finish_ai_call', {
    p_call_id: callId,
    p_model: model ?? null,
    p_input_tokens: inputTokens ?? null,
    p_output_tokens: outputTokens ?? null,
  });
  if (error) console.error('Failed to record an AI call:', error);
};

/** Gives back the calls of a request the AI never answered. */
export const refundAICall = async (callId: number) => {
  const { error } = await createSupabaseAdminClient().rpc('refund_ai_call', {
    p_call_id: callId,
  });
  if (error) console.error('Failed to refund an AI call:', error);
};
