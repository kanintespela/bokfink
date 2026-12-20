import type { Uuid } from '../id/uuidv7';
import type { Underlag } from './underlag';

/** What the rule needs to know of a booked verifikat. */
export interface Annulleringsspar {
  readonly annullerar?: Uuid | undefined;
}

/**
 * The ids of the verifikat that some annulment points at.
 *
 * The link goes forwards only, from the reversal to the original, so "was
 * this annulled" is answered by looking for a verifikat whose `annullerar`
 * matches (see annullera).
 */
export function annulleradeId(
  verifikat: ReadonlyMap<Uuid, Annulleringsspar>,
): ReadonlySet<Uuid> {
  const ider = new Set<Uuid>();
  for (const post of verifikat.values()) {
    if (post.annullerar !== undefined) {
      ider.add(post.annullerar);
    }
  }
  return ider;
}

/**
 * True when an underlag's every link is to an annulled verifikat or to the
 * annulment of one, and at least one is annulled.
 *
 * Such a receipt documents an event whose entry was undone, so it is free to
 * document the entry that replaces it. Anything linked to a live verifikat or
 * to a draft is not free: that is the one-receipt-two-bookings mistake the
 * assistant guards against, and a link to something that is not a booked
 * verifikat (a draft) counts as live.
 */
export function arFrigjort(
  underlag: Underlag,
  verifikat: ReadonlyMap<Uuid, Annulleringsspar>,
  annullerade: ReadonlySet<Uuid> = annulleradeId(verifikat),
): boolean {
  if (underlag.verifikat.length === 0) {
    return false;
  }
  let enAnnullerad = false;
  for (const id of underlag.verifikat) {
    const post = verifikat.get(id);
    if (post === undefined) {
      return false;
    }
    if (annullerade.has(id)) {
      enAnnullerad = true;
    } else if (post.annullerar === undefined) {
      return false;
    }
  }
  return enAnnullerad;
}
