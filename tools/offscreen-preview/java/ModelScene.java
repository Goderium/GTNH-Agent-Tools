import java.nio.FloatBuffer;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Properties;
import java.util.Set;

import org.lwjgl.BufferUtils;
import org.lwjgl.opengl.GL11;

/** The grid is immutable for a batch. Only the camera-relative matrices and passes vary. */
abstract class ModelScene implements Preview.Scene {
    private final Set<String> submitted = new LinkedHashSet<>();
    private final FloatBuffer modelView = BufferUtils.createFloatBuffer(16);
    private double[][] tracks = new double[0][];
    private double[][] points = new double[0][];
    private int width, height;
    protected VoxelMesh mesh;
    protected Preview.Frame frame;
    protected boolean lock;
    protected double start;

    public void prepare(Properties settings, VoxelMesh model) {
        mesh = model;
        width = Integer.parseInt(settings.getProperty("width"));
        height = Integer.parseInt(settings.getProperty("height"));
        start = Preview.number(settings, "start");
        lock = Boolean.parseBoolean(settings.getProperty("lockPose"));
        int count = Integer.parseInt(settings.getProperty("tracks", "0"));
        tracks = new double[count][];
        points = new double[count][5];
        for (int i = 0; i < count; i++) tracks[i] = values(settings, "track." + i);
    }

    static double[] values(Properties p, String name) {
        return Arrays.stream(p.getProperty(name).split(",")).mapToDouble(Double::parseDouble).toArray();
    }

    protected void begin(Preview.Frame f) {
        frame = f;
        submitted.clear();
        for (double[] point : points) Arrays.fill(point, Double.NaN);
    }

    public String submitted() {
        return String.join("|", submitted);
    }

    protected void mark(String name) {
        submitted.add(name);
    }

    protected void solid(int group) {
        if (mesh.faces(group, false) == 0) return;
        mesh.solid(group);
        mark("solid" + group);
        track(group);
    }

    protected void glass(int group) {
        if (mesh.faces(group, true) == 0) return;
        mesh.glass(group);
        mark("glass" + group);
        track(group);
    }

    // Read the actual model-view matrix inside the draw callback, including any group rotation.
    private void track(int group) {
        boolean read = false;
        for (int i = 0; i < tracks.length; i++) {
            if (tracks[i][0] != group || !Double.isNaN(points[i][0])) continue;
            if (!read) {
                modelView.clear();
                GL11.glGetFloat(GL11.GL_MODELVIEW_MATRIX, modelView);
                read = true;
            }
            double[] t = tracks[i], out = points[i];
            double[] eye = new double[3];
            for (int axis = 0; axis < 3; axis++) {
                eye[axis] = modelView.get(axis) * t[1] + modelView.get(axis + 4) * t[2]
                    + modelView.get(axis + 8) * t[3] + modelView.get(axis + 12);
            }
            var c = frame.camera();
            double sin = Math.sin(c.azimuth()), cos = Math.cos(c.azimuth());
            double p = Math.sin(c.pitch()), q = Math.cos(c.pitch());
            double z = -p * eye[1] + q * eye[2];
            out[0] = c.eyeX() + cos * eye[0] + sin * z;
            out[1] = c.eyeY() + q * eye[1] + p * eye[2];
            out[2] = c.eyeZ() - sin * eye[0] + cos * z;
            if (!c.ortho() && eye[2] > -1) continue;
            double scale = Math.min(width, height) / c.span() * (c.ortho() ? 1 : -c.distance() / eye[2]);
            out[3] = width * .5 + eye[0] * scale;
            out[4] = height * .5 - eye[1] * scale;
        }
    }

    protected Map<String, Double> withTracks(Map<String, Double> data) {
        String[] fields = { "X", "Y", "Z", "PixelX", "PixelY" };
        for (int i = 0; i < points.length; i++) {
            for (int k = 0; k < fields.length; k++) data.put("cell" + i + fields[k], points[i][k]);
        }
        return data;
    }
}
