import { useEffect, useState } from "react";

const read = (): string => window.location.hash.replace(/^#/, "") || "/";

/** The current page, taken from the part of the address after "#" (so no server setup is needed). */
export function useRoute(): string {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onChange = () => setRoute(read());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
