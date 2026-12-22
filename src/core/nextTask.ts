/**
 * Lets waiting messages reach this thread. Promises resolve as microtasks, which hold back every
 * message; a message to itself does not, and it avoids the 4 ms that browsers add to repeated timers.
 */
export function nextTask(): Promise<void> {
  const { port1, port2 } = new MessageChannel();
  return new Promise((resolve) => {
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
