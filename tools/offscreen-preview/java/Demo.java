import java.util.Properties;
import java.util.Set;

import org.lwjgl.opengl.GL11;

/** A synthetic orrery built entirely from immediate-mode geometry. */
final class Demo implements Preview.Scene {
    private double locked = Double.NaN;

    public void prepare(Properties settings, VoxelMesh mesh) {
        if (Boolean.parseBoolean(settings.getProperty("lockPose"))) locked = Preview.number(settings, "start");
    }

    public static void main(String[] args) throws Exception {
        Preview.run(new Demo(), Preview.settings());
    }

    public Set<String> layers() {
        return Set.of("gem", "orbits");
    }

    public void draw(Preview.Frame frame) {
        var cam = frame.camera();
        double time = Double.isNaN(locked) ? frame.seconds() : locked;
        GL11.glTranslated(-cam.eyeX(), -cam.eyeY(), -cam.eyeZ());
        if (frame.layers().contains("gem")) {
            GL11.glPushMatrix();
            GL11.glRotated(time * 27, 0, 1, 0);
            double pulse = .95 + .08 * Math.cos(frame.phase() * Math.PI);
            gem(1.25 * pulse, 2.1 * pulse, false);
            GL11.glPopMatrix();
        }
        if (!frame.layers().contains("orbits")) return;
        for (int i = 0; i < 3; i++) {
            GL11.glPushMatrix();
            GL11.glRotated(120 * i + time * 12, 0, 1, 0);
            GL11.glRotated(30 + 17 * i, 1, 0, 0);
            GL11.glRotated(time * (48 + 13 * i), 0, 1, 0);
            double r = 2.65 + i * .55;
            orbit(r);
            GL11.glTranslated(r, 0, 0);
            gem(.24, .33, true);
            GL11.glPopMatrix();
        }
    }

    // A round section stays visible when an orbit turns edge-on.
    private static void orbit(double r) {
        for (int k = 0; k < 8; k++) {
            GL11.glBegin(GL11.GL_QUAD_STRIP);
            for (int j = 0; j <= 144; j++) {
                double a = j * Math.PI / 72;
                for (int v = k; v <= k + 1; v++) {
                    double b = v * Math.PI / 4;
                    double radius = r + .034 * Math.cos(b);
                    float light = (float) ((.83 + .17 * Math.sin(b)) * (1 - .76 * j / 144));
                    GL11.glColor3f(.29f * light, .81f * light, light);
                    GL11.glVertex3d(radius * Math.cos(a), .034 * Math.sin(b), radius * Math.sin(a));
                }
            }
            GL11.glEnd();
        }
    }

    private static void gem(double radius, double height, boolean gold) {
        GL11.glBegin(GL11.GL_TRIANGLES);
        for (int side = -1; side <= 1; side += 2) {
            for (int i = 0; i < 8; i++) {
                GL11.glColor3f(1, .96f, gold ? .65f : 1);
                GL11.glVertex3d(0, height * side, 0);
                float v = (i % 3 + 2) * (side > 0 ? .24f : .14f);
                if (gold) GL11.glColor3f(1, .72f * v, .12f);
                else GL11.glColor3f(.11f * v, .76f * v, v);
                for (int j = i; j <= i + 1; j++) {
                    double a = j * Math.PI / 4;
                    GL11.glVertex3d(radius * Math.cos(a), 0, radius * Math.sin(a));
                }
            }
        }
        GL11.glEnd();
    }

    public void check(Preview preview) {
        var cam = new Preview.Camera(0, 0, 0, Math.PI, 0, 20, 9);
        preview.render(this, new Preview.Frame(cam, 0, 0, Set.of(), 0));
        Preview.require(preview.rgb(220, 220) == 0, "Expected empty frame");
        preview.render(this, new Preview.Frame(cam, 0, 0, layers(), 0));
        Preview.require(preview.rgb(220, 220) != 0, "Missing gem");
        preview.result("demoChecks", 2);
    }
}
