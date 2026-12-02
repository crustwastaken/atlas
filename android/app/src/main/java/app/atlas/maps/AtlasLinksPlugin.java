package app.atlas.maps;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.webkit.WebSettings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * Receives links Android sends to Atlas: geo: and google.navigation: links, Google Maps web links
 * (once the user enables them under "Open by default"), and text shared to Atlas, such as a
 * place shared from Google Maps. Parsing happens in JavaScript (public/links.js).
 */
@CapacitorPlugin(name = "AtlasLinks")
public class AtlasLinksPlugin extends Plugin {

    /** Short-link hosts Atlas may ask where a link points. Nothing else is ever contacted. */
    private static final Set<String> SHORT_HOSTS = new HashSet<>(Arrays.asList("maps.app.goo.gl", "goo.gl"));

    private JSObject pending;

    @Override
    public void load() {
        if (handle(getActivity().getIntent())) {
            // Don't hand the same launch link over again if the activity is recreated.
            getActivity().setIntent(new Intent(Intent.ACTION_MAIN));
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        handle(intent);
    }

    private boolean handle(Intent intent) {
        if (intent == null) return false;
        JSObject link = new JSObject();
        String action = intent.getAction();
        if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null) {
            link.put("kind", "view");
            link.put("url", intent.getData().toString());
        } else if (Intent.ACTION_SEND.equals(action)) {
            CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (text == null) return false;
            link.put("kind", "share");
            link.put("text", text.toString());
            String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            if (subject != null) link.put("subject", subject);
        } else {
            return false;
        }
        if (hasListeners("link")) {
            notifyListeners("link", link);
        } else {
            pending = link; // picked up by takePending() once the app has started
        }
        return true;
    }

    /** The link that started the app, if any (delivered once). */
    @PluginMethod
    public void takePending(PluginCall call) {
        JSObject result = new JSObject();
        if (pending != null) {
            result.put("link", pending);
            pending = null;
        }
        call.resolve(result);
    }

    /**
     * Follows a Google short link (maps.app.goo.gl / goo.gl) to the address it points to, without
     * loading that address. Only short-link hosts are contacted. Called only after the user agrees.
     */
    @PluginMethod
    public void expandShortLink(final PluginCall call) {
        final String start = call.getString("url");
        if (start == null || !isShortHost(start)) {
            call.reject("Not a Google short link", "BAD_LINK");
            return;
        }
        final String userAgent = WebSettings.getDefaultUserAgent(getContext());
        new Thread(() -> {
            String current = start;
            try {
                for (int hop = 0; hop < 5; hop++) {
                    HttpURLConnection connection = (HttpURLConnection) new URL(current).openConnection();
                    connection.setInstanceFollowRedirects(false);
                    connection.setConnectTimeout(8000);
                    connection.setReadTimeout(8000);
                    connection.setRequestProperty("User-Agent", userAgent);
                    int status = connection.getResponseCode();
                    String location = connection.getHeaderField("Location");
                    connection.disconnect();
                    if (status < 300 || status >= 400 || location == null) {
                        call.reject("The short link didn't lead to a map address", "NO_REDIRECT");
                        return;
                    }
                    current = new URL(new URL(current), location).toString();
                    if (!isShortHost(current)) {
                        JSObject result = new JSObject();
                        result.put("url", current);
                        call.resolve(result);
                        return;
                    }
                }
                call.reject("Too many redirects", "NO_REDIRECT");
            } catch (Exception e) {
                call.reject("Couldn't reach Google to expand the link", "NETWORK");
            }
        }).start();
    }

    /** Opens Android's "Open by default" screen for Atlas, where Google Maps links can be enabled. */
    @PluginMethod
    public void openLinkSettings(PluginCall call) {
        Uri pkg = Uri.parse("package:" + getContext().getPackageName());
        Intent intent = Build.VERSION.SDK_INT >= 31
            ? new Intent(Settings.ACTION_APP_OPEN_BY_DEFAULT_SETTINGS, pkg)
            : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
        } catch (Exception e) {
            Intent details = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg);
            details.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(details);
        }
        call.resolve();
    }

    private static boolean isShortHost(String url) {
        try {
            Uri uri = Uri.parse(url);
            return "https".equals(uri.getScheme()) && uri.getHost() != null && SHORT_HOSTS.contains(uri.getHost().toLowerCase());
        } catch (Exception e) {
            return false;
        }
    }
}
