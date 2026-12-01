import { Redirect } from 'expo-router';

// The "add" tab's tabPress listener always calls preventDefault() and
// pushes /suggest instead (see app-tabs.tsx) — this route should never
// actually mount. It exists only because expo-router's file-based Tabs
// requires a route file for every Tabs.Screen name.
export default function AddTabFallback() {
  return <Redirect href="/suggest" />;
}
