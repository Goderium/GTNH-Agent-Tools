import java.io.IOException;
import java.util.HashMap;
import java.util.Map;
import java.util.Properties;
import java.util.Set;

import org.lwjgl.opengl.GL11;

/** Pure geometry. Motion is defined by the input in workbench degrees (+X towards +Z). */
final class StructureScene extends ModelScene {
    private double[][] groups;
    private double[] angles;
    private boolean assembled;

    public static void main(String[] args) throws Exception {
        Preview.run(new StructureScene(), Preview.settings());
    }

    public void prepare(Properties p, VoxelMesh mesh) {
        super.prepare(p, mesh);
        assembled = "restored".equals(p.getProperty("drive"));
        groups = new double[1 + Integer.parseInt(p.getProperty("groups"))][];
        angles = new double[groups.length];
        for (int i = 1; i < groups.length; i++) groups[i] = values(p, "group." + i);
    }

    public Set<String> layers() {
        return Set.of("solid", "glass");
    }

    public void draw(Preview.Frame f) {
        begin(f);
        var c = f.camera();
        GL11.glTranslated(-c.eyeX(), -c.eyeY(), -c.eyeZ());
        for (int i = 1; i < groups.length; i++) {
            angles[i] = assembled ? 0 : groups[i][4] + (lock ? start : f.seconds()) * groups[i][3];
        }
        for (int pass = 0; pass < 2; pass++) {
            if (!f.layers().contains(pass == 0 ? "solid" : "glass")) continue;
            for (int i = 0; i < groups.length; i++) {
                GL11.glPushMatrix();
                if (i > 0) {
                    double[] g = groups[i];
                    GL11.glTranslated(g[0], g[1], g[2]);
                    GL11.glRotated(-angles[i], 0, 1, 0);
                    GL11.glTranslated(-g[0], -g[1], -g[2]);
                }
                if (pass == 0) solid(i);
                else glass(i);
                GL11.glPopMatrix();
            }
        }
    }

    public Map<String, Double> measurements(Preview.Frame f) {
        Map<String, Double> data = new HashMap<>();
        for (int i = 1; i < groups.length; i++) data.put("group" + i + "Deg", angles[i]);
        return withTracks(data);
    }

    public void check(Preview preview) throws IOException {
        StructureChecks.run(preview);
    }
}
