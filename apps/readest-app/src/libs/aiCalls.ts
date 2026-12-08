import { createSupabaseAdminClient } from '@/utils/supabase';

// Readest Cloud AI requests, charged in credits by migration 037's functions:
// a plan's credits a week, from the first request of the week, then the
// credits of bought packs.

export interface AIStart {
  /** Null when the request may not start. */
  callId: number | null;
  /** Why not: the week and the packs are used up, or 8 requests are running. */
  refused: 'credits' | 'busy' | null;
}

export const startAICall = async (
  userId: string,
  feature: string,
  maxCredits: number,
  planCredits: number,
  packCredits: number,
): Promise<AIStart> => {
  const { data, error } = await createSupabaseAdminClient().rpc('start_ai_call', {
    p_user_id: userId,
    p_feature: feature,
    p_max_credits: maxCredits,
    p_plan_credits: planCredits,
    p_pack_credits: packCredits,
  });
  if (error) throw error;
  const row = (data as { call_id: number | null; refused: AIStart['refused'] }[])[0]!;
  return { callId: row.call_id, refused: row.refused };
};

/** Charges a request what its reply cost, and records its tokens. */
export const finishAICall = async (
  callId: number,
  credits: number,
  model: string | undefined,
  inputTokens: number,
  outputTokens: number,
) => {
  const { error } = await createSupabaseAdminClient().rpc('finish_ai_call', {
    p_call_id: callId,
    p_credits: credits,
    p_model: model ?? null,
    p_input_tokens: Math.round(inputTokens),
    p_output_tokens: Math.round(outputTokens),
  });
  if (error) console.error('Failed to charge an AI call:', error);
};

/** Forgets a request the AI never answered. */
export const refundAICall = async (callId: number) => {
  const { error } = await createSupabaseAdminClient().rpc('refund_ai_call', {
    p_call_id: callId,
  });
  if (error) console.error('Failed to refund an AI call:', error);
};
