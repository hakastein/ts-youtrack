import { YouTrackError, quote } from "../errors.js";
import { memberOf } from "../normalize.js";
import { decodedInvalid } from "../transport.js";
import type { ServiceContext } from "./context.js";

const STAR_FIELDS = "star(id)";
const STAR_TARGET = `/api/users/me/profiles/general?fields=${STAR_FIELDS}`;

const STAR_AS_TAG =
  "the tag %s is the star of the user, which YouTrack keeps apart from the tags of an issue: the " +
  "star of an issue is written as its star";

export interface HungTag {
  readonly id: string;
  readonly name: string;
  readonly owner: string;
}

export async function readStarId(
  ctx: ServiceContext,
  fresh: boolean,
  signal?: AbortSignal,
): Promise<{ id: string; fromCache: boolean }> {
  if (!fresh) {
    const cached = await ctx.cache.getStarId(STAR_TARGET);
    if (cached !== null) {
      return { id: cached, fromCache: true };
    }
  }
  const decoded = await ctx.transport.readJson({
    path: "users/me/profiles/general",
    query: { fields: STAR_FIELDS },
    expectList: false,
    signal,
  });
  let id = "";
  const star = decoded.objects[0]!["star"];
  if (star !== null && star !== undefined) {
    const rawId = memberOf(star, "id");
    if (typeof rawId !== "string") {
      throw decodedInvalid(decoded, "the star of the user arrived with an id other than a string");
    }
    id = rawId;
  }
  await ctx.cache.setStarId(STAR_TARGET, id);
  return { id, fromCache: false };
}

/**
 * Refuses the current user's star tag among tags hung on an issue.
 * If matched via cache, re-reads from the server before refusing.
 */
export async function rejectStarTags(
  ctx: ServiceContext,
  tags: readonly HungTag[],
  signal?: AbortSignal,
): Promise<void> {
  if (tags.length === 0) {
    return;
  }
  for (const fresh of [false, true]) {
    const { id: starId, fromCache } = await readStarId(ctx, fresh, signal);
    const matched = starId !== "" ? tags.find((t) => t.id === starId) : undefined;
    if (!matched) {
      return;
    }
    if (!fromCache) {
      throw new YouTrackError("bad_usage", STAR_AS_TAG.replace("%s", quote(matched.name)));
    }
  }
}
