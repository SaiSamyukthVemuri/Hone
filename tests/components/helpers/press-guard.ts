import { act } from "react";

/** Waits, in real time, until a payment button at rest on its words can be pressed. */
export const pressGuardRest = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 750)); });
