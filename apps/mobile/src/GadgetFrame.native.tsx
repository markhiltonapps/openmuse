import { WebView } from "react-native-webview";

/**
 * A gadget in the phone app: its page in a web view with nothing to reach. There's no host here yet, so
 * the kit falls back to what the web view has (the phone's own voice where it has one, typed answers);
 * Neddy's voice and motion come with the watch work. The web app is the full experience today.
 */
export default function GadgetFrame({
  document,
  title,
  height,
}: {
  id: string;
  document: string;
  title: string;
  height: number;
  dark?: boolean;
  onProblem?: (message: string) => void;
}) {
  return (
    <WebView
      source={{ html: document }}
      accessibilityLabel={title}
      originWhitelist={["about:*"]}
      incognito
      mediaPlaybackRequiresUserAction={false}
      onShouldStartLoadWithRequest={(request) => /^about:/.test(request.url)}
      style={{ height }}
    />
  );
}
