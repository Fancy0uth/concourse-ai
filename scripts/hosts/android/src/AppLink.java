package ai.livekit.guestdemo;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Pure Java policy shared by the activity and the host-side test. */
final class AppLink {
    private final String site;
    AppLink(String site) {
        URI uri = URI.create(site);
        if (uri.getHost() == null || uri.getRawUserInfo() != null ||
                uri.getRawQuery() != null || uri.getRawFragment() != null ||
                !uri.getRawPath().isEmpty() ||
                !("https".equals(uri.getScheme()) ||
                 ("http".equals(uri.getScheme()) && "127.0.0.1".equals(uri.getHost())))) {
            throw new IllegalArgumentException("Invalid service origin");
        }
        this.site = site;
    }

    boolean accepts(String address) {
        String prefix = site + "/p/";
        return address != null && address.startsWith(prefix) &&
                address.substring(prefix.length()).matches("[a-zA-Z0-9_-]{24}");
    }

    boolean origin(String value) {
        return site.equals(value) || (site+"/").equals(value);
    }

    boolean resource(String address) {
        return address != null && address.startsWith(site + "/") && !address.contains("\\");
    }

    static boolean published(Object channel, Object generation) {
        return "app".equals(channel) && (generation instanceof Integer || generation instanceof Long)
            && ((Number)generation).longValue() > 0;
    }

    /** Called on a worker thread. Never send a visitor credential on preflight. */
    String readConfig(String address) throws IOException {
        if (!accepts(address)) throw new IllegalArgumentException("Untrusted address");
        HttpURLConnection c = (HttpURLConnection)new URL(address + "/api/config").openConnection();
        try {
            c.setConnectTimeout(6000);
            c.setReadTimeout(6000);
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setRequestProperty("Accept","application/json");
            if (c.getResponseCode() != 200) return null;
            String mime = c.getContentType();
            if (mime == null || !"application/json".equalsIgnoreCase(mime.split(";",2)[0].trim())) return null;
            if (c.getContentLengthLong() > 65536) return null;
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (InputStream input = c.getInputStream()) {
                byte[] buffer = new byte[2048];
                int n;
                while ((n = input.read(buffer)) != -1) {
                    if (bytes.size() + n > 65536) return null;
                    bytes.write(buffer, 0, n);
                }
            }
            return new String(bytes.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            c.disconnect();
        }
    }
}
