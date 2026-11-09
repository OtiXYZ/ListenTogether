package xyz.otisuki.tongpin;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.spec.MGF1ParameterSpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;
import java.util.Base64;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;
import javax.crypto.spec.SecretKeySpec;

final class NetEaseGrant {
    static final String KEY_ID = "579d5e134f0352aa";
    // SPKI from the public production connector at otisuki.xyz/music/netease-browser-bridge.zip.
    private static final String PUBLIC_KEY_SPKI =
        "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAlBcBnwgdZzJMR+cazoNtZ5n1ovO2ILkLfnVV5emIZVOzVjzNBJ5FR7YyVJP++2IeAmY9K95ncdRH3OWxwhQb/D00DyeMRF4kSMOXeqp/vySZ+0pQK/CXA7mE79EAuUDkEMqzfP3Kq0pjmKBAOCRK6n3gelSOTcCin0N3z7+VeZNXbFD6GiwI0caceI5ITtvAzZIsnFK24pXtyBjae9f1p48PvF6NVVZjDm0wVfoCyhjScA1vlyenPanEy8JeZ6UD9VDMn861LDSS9v1I4WsKeah2JaOGsJh4HsQF/mi1szS8dOF/eciGfrrF1uEhJeK9gfP9P7qwRSIYqDuAQu33bwIDAQAB";
    private static final Pattern UUID = Pattern.compile("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}");
    private static final Pattern NONCE = Pattern.compile("[A-Za-z0-9_-]{43}");
    private static final Pattern COOKIE_VALUE = Pattern.compile("[\\x21-\\x3A\\x3C-\\x7E]{1,4096}");
    private static final SecureRandom RANDOM = new SecureRandom();

    private NetEaseGrant() {}

    static boolean isFlowId(String value) {
        return value != null && UUID.matcher(value).matches();
    }

    static boolean isNonce(String value) {
        if (value == null || !NONCE.matcher(value).matches()) return false;
        byte[] decoded = Base64.getUrlDecoder().decode(value);
        return decoded.length == 32 && Base64.getUrlEncoder().withoutPadding().encodeToString(decoded).equals(value);
    }

    static boolean isCookieValue(String value) {
        return value != null && COOKIE_VALUE.matcher(value).matches();
    }

    static PublicKey pinnedKey() throws GeneralSecurityException {
        byte[] spki = Base64.getDecoder().decode(PUBLIC_KEY_SPKI);
        PublicKey key = KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(spki));
        if (!KEY_ID.equals(keyId(key))) throw new GeneralSecurityException("Invalid connector public key");
        return key;
    }

    private static String keyId(PublicKey key) throws GeneralSecurityException {
        byte[] fingerprint = MessageDigest.getInstance("SHA-256").digest(key.getEncoded());
        StringBuilder hex = new StringBuilder(16);
        for (int index = 0; index < 8; index++) {
            int value = fingerprint[index] & 0xff;
            hex.append(Character.forDigit(value >>> 4, 16));
            hex.append(Character.forDigit(value & 0x0f, 16));
        }
        return hex.toString();
    }

    static String seal(String flowId, String nonce, String cookie, PublicKey key) throws GeneralSecurityException {
        if (!isFlowId(flowId) || !isNonce(nonce) || !isCookieValue(cookie)) {
            throw new GeneralSecurityException("Invalid connector input");
        }
        byte[] aesKey = new byte[32];
        byte[] iv = new byte[12];
        RANDOM.nextBytes(aesKey);
        RANDOM.nextBytes(iv);
        // Flow ID and nonce have fixed alphabets. Only quotes and backslashes need JSON escaping in the ASCII cookie value.
        String escapedCookie = cookie.replace("\\", "\\\\").replace("\"", "\\\"");
        byte[] plaintext = ("{\"flowId\":\"" + flowId + "\",\"nonce\":\"" + nonce
            + "\",\"cookieValue\":\"" + escapedCookie + "\"}").getBytes(StandardCharsets.UTF_8);
        try {
            if (plaintext.length > 8192) throw new GeneralSecurityException("Connector input too large");
            String aad = "{\"version\":1,\"origin\":\"" + BuildConfig.SITE_ORIGIN
                + "\",\"path\":\"/music/\",\"platform\":\"netease\",\"flowId\":\"" + flowId + "\"}";
            Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
            aes.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(aesKey, "AES"), new GCMParameterSpec(128, iv));
            aes.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
            byte[] ciphertext = aes.doFinal(plaintext);

            Cipher rsa = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding");
            rsa.init(Cipher.ENCRYPT_MODE, key, new OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT));
            byte[] wrappedKey = rsa.doFinal(aesKey);
            Base64.Encoder base64 = Base64.getEncoder();
            return "{\"version\":1,\"keyId\":\"" + keyId(key) + "\",\"wrappedKey\":\"" + base64.encodeToString(wrappedKey)
                + "\",\"iv\":\"" + base64.encodeToString(iv) + "\",\"ciphertext\":\"" + base64.encodeToString(ciphertext) + "\"}";
        } finally {
            Arrays.fill(plaintext, (byte) 0);
            Arrays.fill(aesKey, (byte) 0);
        }
    }
}
