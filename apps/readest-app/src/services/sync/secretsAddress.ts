import { hlcCompare } from '@/libs/crdt';
import { isCipherEnvelope } from '@/types/replica';
import type { FieldsObject } from '@/types/replica';

/** The field whose stamp says when a record's secrets last got another address. */
export const ORIGIN_CHANGED = 'originChanged';

/** Who gets the secrets of a service at `address`. One that can't be parsed stands for itself. */
export const secretsOriginOf = (address: unknown): string => {
  const url = typeof address === 'string' ? address : '';
  try {
    const { origin } = new URL(url);
    return origin === 'null' ? url : origin;
  } catch {
    return url;
  }
};

/**
 * Removes the secrets of a pulled row that were entered for another address
 * than the one it has now, and returns their names. A secret names its origin;
 * one without, cleared or from an older version, belongs to the address until
 * that last changed.
 */
export const dropSecretsOfOtherAddress = (
  fields: FieldsObject,
  secrets: readonly string[],
  addressField: string,
): string[] => {
  const origin = secretsOriginOf(fields[addressField]?.v);
  const changedAt = fields[ORIGIN_CHANGED]?.t;
  const dropped = secrets.filter((name) => {
    const secret = fields[name];
    if (!secret) return false;
    const enteredFor = isCipherEnvelope(secret.v) ? secret.v.o : undefined;
    if (enteredFor !== undefined) return enteredFor !== origin;
    return !!changedAt && hlcCompare(secret.t, changedAt) < 0;
  });
  for (const name of dropped) delete fields[name];
  return dropped;
};
