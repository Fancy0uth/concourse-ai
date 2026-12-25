package ai.livekit.guestdemo;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicInteger;

public class HostTest {
    static void verify(boolean match) { if (!match) throw new AssertionError("Host policy mismatch"); }
    public static void main(String[] args) throws Exception {
        if (args.length == 2) {
            // The workspace test starts its own isolated loopback server.
            verify(args[0].matches("http://127\\.0\\.0\\.1:[0-9]{1,5}"));
            AppLink host = new AppLink(args[0]);
            String result = host.readConfig(args[0]+"/p/"+args[1]);
            System.out.write((result==null?"null":result).getBytes(StandardCharsets.UTF_8));
            return;
        }
        String origin = "https://desk.example.com";
        String path = "/p/abcdefghijklmnopqrst-x_1";
        AppLink policy = new AppLink(origin);
        verify(policy.accepts(origin + path));
        verify(new AppLink("http://127.0.0.1:3211").accepts("http://127.0.0.1:3211"+path));
        for (String extra : new String[]{"?from=x","#x","/","/../admin","%2f","/api/config"," "}) {
            verify(!policy.accepts(origin + path + extra));
        }
        for (String host : new String[]{"https://desk.example.com.invalid", "https://desk.example.com@sample.invalid",
                "http://desk.example.com","https://desk.example.com:9000"}) {
            verify(!policy.accepts(host+path));
            verify(!policy.resource(host+path));
            verify(!policy.origin(host));
        }
        for (String bad : new String[]{"http://192.0.2.1", "https://a@b", "https://a/", "file:///path"}) {
            try { new AppLink(bad); throw new AssertionError("Invalid origin allowed"); }
            catch (IllegalArgumentException expected) { }
        }
        verify(AppLink.published("app",1));
        verify(AppLink.published("app",2L));
        verify(!AppLink.published("web",1));
        for (Object generation : new Object[]{null,"1",false,0,-1,1.5}) {
            verify(!AppLink.published("app",generation));
        }
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        String local = "http://127.0.0.1:"+server.getAddress().getPort();
        AtomicInteger calls = new AtomicInteger();
        server.createContext("/", exchange -> {
            int index = calls.incrementAndGet();
            try {
                if (!exchange.getRequestURI().toString().equals(path+"/api/config")
                        || !exchange.getRequestMethod().equals("GET")
                        || exchange.getRequestHeaders().containsKey("Authorization")) {
                    exchange.sendResponseHeaders(403,-1);
                    return;
                }
                exchange.getResponseHeaders().set("Content-Type", index==3?"text/html":"application/json; charset=utf-8");
                if (index==2) {
                    exchange.getResponseHeaders().set("Location", local+"/other");
                    exchange.sendResponseHeaders(302,-1);
                    return;
                }
                byte[] body = (index==4 || index==5) ? new byte[65537] : "{\"channel\":\"app\",\"generation\":1}".getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(200,index==5?0:body.length);
                exchange.getResponseBody().write(body);
            } finally {
                exchange.close();
            }
        });
        server.start();
        try {
            AppLink probe = new AppLink(local);
            verify(probe.readConfig(local+path).contains("\"app\""));
            for(int i=0;i<4;i++) verify(probe.readConfig(local+path)==null);
            try {
                probe.readConfig(local+path+"/other");
                throw new AssertionError("Unexpected request");
            } catch (IllegalArgumentException expected) { }
            verify(calls.get()==5);
        } finally {
            server.stop(0);
        }
        System.out.println("Android channel and transport passed: exact origin, generation, redirect, MIME type, fixed/chunked length and no visitor credential.");
    }
}
