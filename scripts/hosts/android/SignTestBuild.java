import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;
import java.io.File;
import java.io.FileInputStream;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.List;

public class SignTestBuild {
    public static void main(String[] args) throws Exception {
        KeyStore store = KeyStore.getInstance("PKCS12");
        char[] password = System.getenv("LIVEX_TEST_SIGN").toCharArray();
        try (FileInputStream key = new FileInputStream(args[0])) {
            store.load(key,password);
        }
        X509Certificate cert = (X509Certificate)store.getCertificate("preview");
        ApkSigner.SignerConfig test = new ApkSigner.SignerConfig.Builder(
                "Local preview", (PrivateKey)store.getKey("preview",password), List.of(cert)).build();
        File target = new File(args[2]);
        new ApkSigner.Builder(List.of(test)).setInputApk(new File(args[1])).setOutputApk(target)
                .setMinSdkVersion(28).setV1SigningEnabled(false)
                .setV2SigningEnabled(true).setV3SigningEnabled(true).setV4SigningEnabled(false)
                .build().sign();
        ApkVerifier.Result result = new ApkVerifier.Builder(target).build().verify();
        if (!result.isVerified() || !result.getSignerCertificates().equals(List.of(cert))) {
            throw new IllegalStateException(result.getErrors().toString());
        }
        System.out.println("Signed APK verified by apksig. v2="+result.isVerifiedUsingV2Scheme()+
                " v3="+result.isVerifiedUsingV3Scheme()+" warnings="+result.getWarnings());
    }
}
