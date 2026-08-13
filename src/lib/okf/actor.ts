import { isActor } from "./v02";

export const OKF_ACTOR_STORAGE_KEY = "onyxwriter.okfActor";

export function validateActor(actor: string): string {
  const value = actor.trim();
  if (!isActor(value)) {
    throw new Error("Set an explicit OKF actor such as human:alex, process:nightly, or tool/version before authoring v0.2.");
  }
  return value;
}

export function loadStoredActor(storage: Pick<Storage, "getItem"> = localStorage): string {
  const value = storage.getItem(OKF_ACTOR_STORAGE_KEY) ?? "";
  return isActor(value) ? value : "";
}

export function storeActor(actor: string, storage: Pick<Storage, "setItem"> = localStorage): string {
  const value = validateActor(actor);
  storage.setItem(OKF_ACTOR_STORAGE_KEY, value);
  return value;
}
