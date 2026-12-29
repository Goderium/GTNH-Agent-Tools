import java.awt.image.BufferedImage;
import java.awt.image.DataBufferInt;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.TreeMap;

import javax.imageio.ImageIO;

import org.lwjgl.BufferUtils;
import org.lwjgl.opengl.GL11;
import org.lwjgl.opengl.Pbuffer;
import org.lwjgl.opengl.PixelFormat;

/** One process, one offscreen context. The model-view origin is the camera. */
final class Preview implements AutoCloseable {
    interface Scene {
        Set<String> layers();
        default void prepare(Properties settings, VoxelMesh mesh) {}
        default String submitted() { return ""; }
        void draw(Frame frame);
        void check(Preview preview) throws IOException;

        default Map<String, Double> measurements(Frame frame) {
            return Map.of();
        }
    }

    record Camera(double x, double y, double z, double yaw, double pitch, double distance, double span, boolean ortho, double range) {
        Camera(double x, double y, double z, double yaw, double pitch, double distance, double span) {
            this(x, y, z, yaw, pitch, distance, span, false, 300);
        }
        // Same yaw, pitch and short-side span convention as structure-preview. Yaw 0 looks from -Z.
        double azimuth() { return Math.PI - yaw; }
        double eyeX() { return x + distance * Math.sin(azimuth()) * Math.cos(pitch); }
        double eyeY() { return y + distance * Math.sin(pitch); }
        double eyeZ() { return z + distance * Math.cos(azimuth()) * Math.cos(pitch); }
    }

    record Variant(String name, Set<String> layers, int background) {}

    record Frame(Camera camera, double seconds, double phase, Set<String> layers, int background) {}

    record Timeline(double start, double phase, double cycle, double fps, String drive, double level,
        double rampSeconds, double left) {
        // The exchange document stores elapsed full-speed equivalent seconds, not wall time.
        private static double integral(double x) {
            return x * x * x * (1 - .5 * x);
        }

        Frame at(int index, Camera camera, Set<String> layers, int background) {
            double dt = index / fps;
            // Restoring the geometry leaves the paused mechanical timestamp intact for a round trip.
            if ("restored".equals(drive)) return new Frame(camera, start, -1, layers, background);
            double until = phase < 0 ? 0 : cycle - phase;
            if ("once".equals(drive) && phase >= 0 && left > until + 1e-8) {
                until += Math.ceil((left - until - 1e-8) / cycle) * cycle;
            }
            boolean finishing = drive.equals("off") || drive.equals("idle") || drive.equals("once");
            double pulse = phase < 0 || (finishing && dt >= until - 1e-9) ? -1 : (phase + dt) % cycle;
            if (cycle - pulse < 1e-9) pulse = 0;
            double on = drive.equals("off") ? Math.min(until, dt) : dt;
            double peak = Math.min(1, level + on / rampSeconds);
            double end = Math.max(0, peak - (dt - on) / rampSeconds);
            double travel = rampSeconds * (2 * integral(peak) - integral(level) - integral(end))
                + Math.max(0, on - (1 - level) * rampSeconds);
            return new Frame(camera, start + travel, pulse, layers, background);
        }
    }

    private final Pbuffer buffer;
    private final int width, height;
    private final ByteBuffer pixels;
    private final Properties results = new Properties();

    private Preview(int width, int height) throws Exception {
        this.width = width;
        this.height = height;
        pixels = BufferUtils.createByteBuffer(width * height * 4);
        buffer = new Pbuffer(width, height, new PixelFormat(8, 24, 0), null);
        try {
            buffer.makeCurrent();
        } catch (Exception | Error e) {
            buffer.destroy();
            throw e;
        }
    }

    @Override
    public void close() {
        buffer.destroy();
    }

    static void require(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    void result(String key, int n) {
        results.setProperty(key, Integer.toString(n));
    }

    void render(Scene scene, Frame frame) {
        require(!buffer.isBufferLost(), "Lost Pbuffer");
        GL11.glViewport(0, 0, width, height);
        int rgb = frame.background();
        GL11.glClearColor((rgb >> 16) / 255f, (rgb >> 8 & 255) / 255f, (rgb & 255) / 255f, 1);
        GL11.glDepthMask(true);
        GL11.glClear(GL11.GL_COLOR_BUFFER_BIT | GL11.GL_DEPTH_BUFFER_BIT);
        Camera c = frame.camera();
        double unit = c.span() / (2 * (c.ortho() ? 1 : c.distance()) * Math.min(width, height));
        double right = unit * width, top = unit * height;
        GL11.glMatrixMode(GL11.GL_PROJECTION);
        GL11.glLoadIdentity();
        if (c.ortho()) {
            GL11.glOrtho(-right, right, -top, top, c.distance() - c.range(), c.distance() + c.range());
        } else {
            GL11.glFrustum(-right, right, -top, top, 1, Math.max(300, c.distance() + c.range()));
        }
        GL11.glMatrixMode(GL11.GL_MODELVIEW);
        GL11.glLoadIdentity();
        GL11.glRotated(Math.toDegrees(c.pitch()), 1, 0, 0);
        GL11.glRotated(-Math.toDegrees(c.azimuth()), 0, 1, 0);
        GL11.glDisable(GL11.GL_TEXTURE_2D);
        GL11.glEnable(GL11.GL_DEPTH_TEST);
        GL11.glPushAttrib(GL11.GL_ALL_ATTRIB_BITS);
        GL11.glPushMatrix();
        try {
            scene.draw(frame);
        } finally {
            GL11.glPopMatrix();
            GL11.glPopAttrib();
        }
        pixels.clear();
        GL11.glReadPixels(0, 0, width, height, GL11.GL_RGBA, GL11.GL_UNSIGNED_BYTE, pixels);
        int error = GL11.glGetError();
        require(error == 0, "OpenGL error " + error + " at " + frame.seconds() + " s");
    }

    // Pixel reads use OpenGL's lower left origin. Only the file export flips Y.
    int rgb(int x, int y) {
        int i = (y * width + x) * 4;
        return (pixels.get(i) & 255) << 16 | (pixels.get(i + 1) & 255) << 8 | (pixels.get(i + 2) & 255);
    }

    private int nonBackground;

    BufferedImage capture(String name, int background) throws IOException {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        int[] data = ((DataBufferInt) image.getRaster().getDataBuffer()).getData();
        nonBackground = 0;
        for (int y = 0; y < height; y++) {
            int offset = (height - y - 1) * width;
            for (int x = 0; x < width; x++) {
                int color = rgb(x, y);
                data[offset + x] = color;
                if (color != background) nonBackground++;
            }
        }
        if (!ImageIO.write(image, "png", Path.of("output", name + ".png").toFile())) {
            throw new IOException("No PNG writer");
        }
        return image;
    }

    static Set<String> enabled(Scene scene, String names) {
        Set<String> layers = switch (names) {
            case "all" -> scene.layers();
            case "none" -> Set.of();
            default -> Set.of(names.split(",", -1));
        };
        if (!scene.layers().containsAll(layers)) {
            throw new IllegalArgumentException("Expected layer names from " + scene.layers() + ", got " + names);
        }
        return layers;
    }

    static void run(Scene scene, Properties p) throws Exception {
        int w = Integer.parseInt(p.getProperty("width")), h = Integer.parseInt(p.getProperty("height"));
        Camera cam = new Camera(number(p, "x"), number(p, "y"), number(p, "z"), number(p, "yaw"),
            number(p, "pitch"), number(p, "distance"), number(p, "span"),
            "orthographic".equals(p.getProperty("projection")), number(p, "range"));
        Timeline timeline = new Timeline(number(p, "start"), number(p, "phase"), number(p, "cycle"),
            number(p, "fps"), p.getProperty("drive"), number(p, "ramp"), number(p, "rampSeconds"), number(p, "left"));
        Variant[] cases = new Variant[Integer.parseInt(p.getProperty("variants"))];
        for (int i = 0; i < cases.length; i++) {
            String prefix = "v" + i + ".";
            cases[i] = new Variant(p.getProperty(prefix + "name"), enabled(scene, p.getProperty(prefix + "layers")),
                Integer.parseInt(p.getProperty(prefix + "background"), 16));
        }
        ImageIO.setUseCache(false);
        Properties checks = new Properties();
        if (Boolean.parseBoolean(p.getProperty("check"))) {
            try (Preview fixture = new Preview(440, 440)) {
                scene.check(fixture);
                checks.putAll(fixture.results);
            }
        }
        try (Preview preview = new Preview(w, h);
            VoxelMesh mesh = Boolean.parseBoolean(p.getProperty("model"))
                ? VoxelMesh.load(Path.of("structure.bin"), Path.of("glass.properties")) : null) {
            scene.prepare(p, mesh);
            preview.results.putAll(checks);
            if (mesh != null) {
                preview.result("sampledGlassFaces", mesh.sampledFaces());
                preview.result("compactGlassFaces", mesh.compactFaces());
                for (int i = 0; i < Integer.parseInt(p.getProperty("parts")); i++) {
                    preview.result("solid." + i, mesh.partFaces(i, false));
                    preview.result("glass." + i, mesh.partFaces(i, true));
                }
                for (int i = 0; i < 256; i++) {
                    if (mesh.backingFaces(i) > 0) preview.result("backing." + i, mesh.backingFaces(i));
                }
            }
            preview.export(scene, cases, cam, timeline, Integer.parseInt(p.getProperty("frames")));
            try (var writer = Files.newBufferedWriter(Path.of("result.properties"))) {
                preview.results.store(writer, null);
            }
        }
    }

    private void export(Scene scene, Variant[] cases, Camera cam, Timeline timeline, int frames) throws IOException {
        try (var log = Files.newBufferedWriter(Path.of("output", "frames.csv"))) {
            Comparison sheet = cases.length > 1 ? new Comparison(width, height, cases.length) : null;
            for (int i = 0; i < frames; i++) {
                String suffix = String.format(Locale.ROOT, "-%06d", i);
                for (int v = 0; v < cases.length; v++) {
                    Variant variant = cases[v];
                    Frame f = timeline.at(i, cam, variant.layers(), variant.background());
                    render(scene, f);
                    String name = (v == 0 ? "frame" : "v" + v) + suffix;
                    BufferedImage image = capture(name, f.background());
                    if (sheet != null) sheet.add(v, variant.name(), image, f);
                    var values = new TreeMap<>(scene.measurements(f));
                    if (i == 0 && v == 0) {
                        log.write("file,seconds,phase,variant,background,layers,nonBackgroundPixels,submitted");
                        for (String key : values.keySet()) log.write("," + key);
                        log.write(",centerRGB");
                        log.newLine();
                    }
                    String layers = String.join("|", variant.layers().stream().sorted().toList());
                    log.write(name + ".png," + f.seconds() + "," + f.phase() + "," + variant.name() + ","
                        + String.format(Locale.ROOT, "%06x", variant.background()) + "," + layers
                        + "," + nonBackground + "," + scene.submitted());
                    for (double value : values.values()) log.write(Double.isNaN(value) ? "," : "," + value);
                    log.write(String.format(Locale.ROOT, ",#%06X", image.getRGB(width / 2, height / 2) & 0xffffff));
                    log.newLine();
                }
                if (sheet != null) sheet.save("compare" + suffix);
            }
        }
    }

    static double number(Properties p, String key) {
        return Double.parseDouble(p.getProperty(key));
    }

    static Properties settings() throws IOException {
        Properties p = new Properties();
        try (var reader = Files.newBufferedReader(Path.of("preview.properties"))) {
            p.load(reader);
        }
        return p;
    }
}
