package cn.toside.music.mobile.utils;

import android.content.Context;
import android.util.Base64;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.zip.CRC32;

/**
 * 【v83】一键授权：内嵌 adb 协议客户端，连接本机 adbd(127.0.0.1:5555)
 * 自动执行 pm grant READ_LOGS，免去用户手打命令。
 * 协议参考 AOSP adb 公开协议（CNXN/AUTH/OPEN/OKAY/WRTE/CLSE），
 * 实现方式与开源 AdbLib(tananaev, Apache-2.0) 同款思路精简合入。
 *
 * AUTH 流程（ro.adb.secure=1 时）：
 *   1. client 发 CNXN
 *   2. adbd 发 AUTH(type=1 TOKEN, 20字节 token)
 *   3. client 发 AUTH(type=2 SIGNATURE, SHA1withRSA 签名 token)
 *   4a. adbd 认识该公钥 → 直接发 CNXN，连接完成
 *   4b. adbd 不认识 → AUTH(type=3 RSAPUBLICKEY, 新 token)
 *       client 发 AUTH(type=2 SIGNATURE, 数据=公钥 payload)，adbd 存 key
 *       并在车机屏幕弹「允许 USB 调试？」——用户允许后 adbd 发 CNXN
 *
 * stage 取值（供 JS 引导提示）：
 *   connect - Socket 连接失败（adbd 未监听 5555，引导 adb tcpip 5555）
 *   auth    - AUTH 等待/握手失败（多为车机屏幕未点「允许 USB 调试」）
 *   cmd     - 命令执行失败（读 adbd 回显判断）
 */
public class AdbGrantHelper {
  private static final String TAG = "AdbGrantHelper";

  private static final int CMD_A_CNXN = 0x004e4e43; // "CNXN"
  private static final int CMD_A_AUTH = 0x41455448; // "AUTH"
  private static final int CMD_A_OPEN = 0x4f50454e; // "OPEN"
  private static final int CMD_A_OKAY = 0x4f4b4159; // "OKAY"
  private static final int CMD_A_WRTE = 0x57525445; // "WRTE"
  private static final int CMD_A_CLSE = 0x434c5345; // "CLSE"

  private static final int A_VERSION = 0x01000001;
  private static final int A_MAXDATA = 4096;

  private static final int AUTH_TOKEN = 1;
  private static final int AUTH_SIGNATURE = 2;
  private static final int AUTH_RSAPUBLICKEY = 3;

  private static final String KEY_FILE = "adb_rsa_key";
  private static final String KEY_FILE_PUB = "adb_rsa_key.pub";
  private static final int CONNECT_TIMEOUT_MS = 6000;
  private static final int READ_TIMEOUT_MS = 45000; // AUTH 可能等用户在车机屏幕点确认

  /** 授权结果：ok=全部成功；stage=失败环节；detail=adbd 回显/异常信息 */
  public static class Result {
    public boolean ok;
    public String stage = "";
    public String detail = "";
  }

  private Socket socket;
  private DataInputStream in;
  private DataOutputStream out;
  private PrivateKey privateKey;
  private PublicKey publicKey;
  private int nextLocalId = 1;
  private int remoteId = 0;

  /** 对外入口：连本机 adbd 执行 pm grant READ_LOGS */
  public Result grantReadLogs(Context ctx) {
    return grantWithCommand(ctx,
      "pm grant " + ctx.getPackageName() + " android.permission.READ_LOGS");
  }

  /** 对外入口 2：任意 shell 命令（复用已配对密钥，用于端到端测试指令 log -t） */
  public Result runShell(Context ctx, String cmd) {
    return grantWithCommand(ctx, cmd);
  }

  private Result grantWithCommand(Context ctx, String cmd) {
    Result result = new Result();
    try {
      loadOrGenerateKeys(ctx);
      connectSocket();
      // stage 按执行进度推进，catch 不再改写：
      // connectSocket 抛错时 stage 尚为空 → catch 兜底 "connect"（Socket 连不上）
      result.stage = "auth"; // authenticate 抛错保持 "auth"（等待车机屏幕确认/握手失败）
      authenticate();
      result.stage = "cmd"; // shell 抛错保持 "cmd"（命令执行失败）
      String output = shell(cmd);
      result.ok = true;
      result.detail = output;
      Log.i(TAG, "shell ok: " + cmd + " -> " + output);
    } catch (Exception e) {
      if (result.stage.isEmpty()) result.stage = "connect";
      result.detail = e.getMessage() != null ? e.getMessage() : e.toString();
      Log.w(TAG, "adb failed at " + result.stage, e);
    } finally {
      close();
    }
    return result;
  }

  private void connectSocket() throws IOException {
    socket = new Socket();
    socket.connect(new InetSocketAddress("127.0.0.1", 5555), CONNECT_TIMEOUT_MS);
    socket.setSoTimeout(READ_TIMEOUT_MS);
    socket.setTcpNoDelay(true);
    in = new DataInputStream(socket.getInputStream());
    out = new DataOutputStream(socket.getOutputStream());
  }

  private void authenticate() throws Exception {
    // 1. client → CNXN
    writeMessage(CMD_A_CNXN, A_VERSION, A_MAXDATA, new byte[0]);

    int authRound = 0;
    while (true) {
      int[] header = readHeader();
      byte[] data = readData(header[3]);
      int cmd = header[0], arg0 = header[1], arg1 = header[2];
      if (cmd == CMD_A_CNXN) {
        remoteId = 0;
        return; // 连接完成
      }
      if (cmd != CMD_A_AUTH) continue;
      if (arg0 == AUTH_TOKEN) {
        // 用私钥签名 token
        Signature sig = Signature.getInstance("SHA1withRSA");
        sig.initSign(privateKey);
        sig.update(data);
        writeMessage(CMD_A_AUTH, AUTH_SIGNATURE, 0, sig.sign());
        authRound++;
      } else if (arg0 == AUTH_RSAPUBLICKEY) {
        // adbd 不认识公钥：发公钥 payload，adbd 存 key 并弹「允许 USB 调试」
        writeMessage(CMD_A_AUTH, AUTH_SIGNATURE, 0, buildPublicKeyPayload());
        authRound++;
      }
      // 防呆：AUTH 无限循环保护（正常最多 3~4 轮）
      if (authRound > 6) throw new IOException("auth handshake loop exceeded");
    }
  }

  /** 执行 shell 命令并收集输出；流关闭（CLSE）或 EOF 后返回 */
  private String shell(String cmd) throws Exception {
    int localId = nextLocalId++;
    byte[] payload = ("shell:" + cmd + "\0").getBytes(StandardCharsets.UTF_8);
    writeMessage(CMD_A_OPEN, localId, 0, payload);

    ByteArrayOutputStream output = new ByteArrayOutputStream();
    long deadline = System.currentTimeMillis() + READ_TIMEOUT_MS;
    while (System.currentTimeMillis() < deadline) {
      int[] header = readHeader();
      byte[] data = readData(header[3]);
      int hcmd = header[0], arg0 = header[1], arg1 = header[2];
      if (hcmd == CMD_A_OKAY && arg1 == localId) {
        remoteId = arg0; // adbd 确认流打开
      } else if (hcmd == CMD_A_WRTE && arg1 == localId) {
        output.write(data);
        // 流控：每收 WRTE 必须回 OKAY，否则 adbd 停发
        writeMessage(CMD_A_OKAY, localId, remoteId, new byte[0]);
      } else if (hcmd == CMD_A_CLSE && arg1 == localId) {
        return output.toString("UTF-8");
      }
    }
    throw new IOException("shell read timeout");
  }

  // ---------- 消息收发 ----------

  private void writeMessage(int cmd, int arg0, int arg1, byte[] data) throws IOException {
    CRC32 crc = new CRC32();
    if (data.length > 0) crc.update(data);
    out.writeInt(cmd);
    out.writeInt(arg0);
    out.writeInt(arg1);
    out.writeInt(data.length);
    out.writeInt((int) crc.getValue());
    out.writeInt(cmd ^ 0xffffffff);
    if (data.length > 0) out.write(data);
    out.flush();
  }

  /** 读 24 字节消息头，返回 {cmd, arg0, arg1, dataLength} */
  private int[] readHeader() throws IOException {
    int cmd = in.readInt();
    int arg0 = in.readInt();
    int arg1 = in.readInt();
    int len = in.readInt();
    int crc = in.readInt(); // 校验值（严格校验省略——本机直连，可靠性高）
    int magic = in.readInt();
    if (magic != (cmd ^ 0xffffffff)) throw new IOException("bad message magic: " + Integer.toHexString(cmd));
    return new int[]{cmd, arg0, arg1, len};
  }

  private byte[] readData(int len) throws IOException {
    byte[] data = new byte[len];
    in.readFully(data);
    return data;
  }

  // ---------- RSA 密钥 ----------

  /** AOSP 公钥格式：base64(X509) + " user@adb" + '\0'，总长 ≤1024 */
  private byte[] buildPublicKeyPayload() {
    byte[] base64 = Base64.encode(publicKey.getEncoded(), Base64.NO_WRAP);
    byte[] suffix = " user@adb\0".getBytes(StandardCharsets.UTF_8);
    byte[] payload = new byte[base64.length + suffix.length];
    System.arraycopy(base64, 0, payload, 0, base64.length);
    System.arraycopy(suffix, 0, payload, base64.length, suffix.length);
    return payload;
  }

  /** 密钥持久化在 app 私有目录；不存在或损坏则重新生成（生成后首次连接 adbd 会弹确认框） */
  private void loadOrGenerateKeys(Context ctx) throws Exception {
    File fPri = new File(ctx.getFilesDir(), KEY_FILE);
    File fPub = new File(ctx.getFilesDir(), KEY_FILE_PUB);
    if (fPri.exists() && fPub.exists()) {
      try {
        KeyFactory kf = KeyFactory.getInstance("RSA");
        privateKey = kf.generatePrivate(new PKCS8EncodedKeySpec(Base64.decode(readAll(fPri), Base64.DEFAULT)));
        publicKey = kf.generatePublic(new X509EncodedKeySpec(Base64.decode(readAll(fPub), Base64.DEFAULT)));
        return;
      } catch (Exception e) {
        Log.w(TAG, "load keys failed, regenerate", e);
        fPri.delete();
        fPub.delete();
      }
    }
    KeyPairGenerator kpg = KeyPairGenerator.getInstance("RSA");
    kpg.initialize(2048, new SecureRandom());
    KeyPair pair = kpg.generateKeyPair();
    privateKey = pair.getPrivate();
    publicKey = pair.getPublic();
    writeAll(fPri, Base64.encodeToString(privateKey.getEncoded(), Base64.NO_WRAP));
    writeAll(fPub, Base64.encodeToString(publicKey.getEncoded(), Base64.NO_WRAP));
  }

  private String readAll(File f) throws IOException {
    FileInputStream fis = new FileInputStream(f);
    ByteArrayOutputStream bos = new ByteArrayOutputStream();
    byte[] buf = new byte[4096];
    int n;
    while ((n = fis.read(buf)) > 0) bos.write(buf, 0, n);
    fis.close();
    return new String(bos.toByteArray(), StandardCharsets.UTF_8).trim();
  }

  private void writeAll(File f, String s) throws IOException {
    FileOutputStream fos = new FileOutputStream(f);
    fos.write(s.getBytes(StandardCharsets.UTF_8));
    fos.close();
  }

  private void close() {
    try { if (socket != null) socket.close(); } catch (Exception ignore) {}
    socket = null;
    in = null;
    out = null;
  }
}
