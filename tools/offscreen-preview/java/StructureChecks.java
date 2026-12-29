import java.awt.image.BufferedImage;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Properties;
import java.util.Set;
import java.util.stream.IntStream;

import javax.imageio.ImageIO;

/** Synthetic checks use the same mesh upload and readback path as user scenes. */
final class StructureChecks {
    static void run(Preview p) throws IOException {
        Path file = Path.of("fixture.bin");
        try (var out = new DataOutputStream(Files.newOutputStream(file))) {
            out.writeInt(4);
            cell(out, 0, 0, 0, 0, 0xff0000, 255, 0);
            cell(out, 0, 1, 1, 0, 0x00ffff, 128, 1);
            cell(out, 2, 0, 2, 1, 0x0099cc, 255, 0);
            cell(out, 3, 0, 3, 2, 0xff9944, 255, 0);
        }
        try (VoxelMesh mesh = VoxelMesh.load(file, null)) {
            Preview.require(mesh.backingFaces(0) == 1 && mesh.partFaces(0, false) == 6 && mesh.partFaces(1, true) == 5,
                "Window hides backing face");
            Preview.require(mesh.faces(1, false) == 6 && mesh.faces(2, false) == 6, "Rotor boundary culled");
            Properties props = new Properties();
            props.setProperty("start", "0");
            props.setProperty("drive", "running");
            props.setProperty("width", "440");
            props.setProperty("height", "440");
            props.setProperty("groups", "2");
            props.setProperty("group.1", "0,0,0,90,0");
            props.setProperty("group.2", "0,0,0,-90,0");
            props.setProperty("tracks", "1");
            props.setProperty("track.0", "1,2,0,0");
            StructureScene test = new StructureScene();
            test.prepare(props, mesh);
            var front = new Preview.Camera(0, 0, 0, Math.PI, 0, 20, 9, true, 300);
            var back = new Preview.Camera(0, 0, 0, 0, 0, 20, 9, true, 300);
            p.render(test, new Preview.Frame(front, 0, 0, test.layers(), 0));
            int mix = p.rgb(220, 220);
            Preview.require((mix & 255) > 50 && (mix >> 16) > 50, "Missing glass or backing");
            p.render(test, new Preview.Frame(back, 0, 0, test.layers(), 0));
            int solid = p.rgb(220, 220);
            Preview.require((solid & 255) == 0 && (solid >> 16) > 100, "Rear glass visible through solid");
            var turn = new Preview.Frame(front, 1, 0, Set.of("solid"), 0);
            p.render(test, turn);
            var m = test.measurements(turn);
            Preview.require(Math.abs(m.get("cell0Z") - 2) < .001 && Math.abs(m.get("cell0PixelX") - 220) < .001,
                "Wrong angle sign or projection");
            p.result("meshChecks", 5);
        }
        checkGlass(p);
    }

    private static void checkGlass(Preview p) throws IOException {
        long variants = IntStream.range(0, 256).map(GlassAtlas::pattern).distinct().count();
        Preview.require(variants == 47 && GlassAtlas.pattern(0) == 0 && GlassAtlas.pattern(255) == 0b001_001_001_001
            && (GlassAtlas.pattern(0x41) & 7) == 4 && (GlassAtlas.pattern(0xc1) & 7) == 1,
            "Compact CTM masks do not match");
        Path dir = Files.createDirectory(Path.of("glass-fixture"));
        BufferedImage png = new BufferedImage(2, 2, BufferedImage.TYPE_INT_ARGB);
        for (int i = 0; i < 4; i++) png.setRGB(i & 1, i >> 1, 0x8000ffff);
        ImageIO.write(png, "png", dir.resolve("glass-1.png").toFile());
        Path props = dir.resolve("glass.properties"), file = dir.resolve("glass.bin");
        Files.writeString(props, "images=1\nimage.1=1\nmaterials=1\nglass.1=1,0,1,1,1,1,1,1\n");
        try (var out = new DataOutputStream(Files.newOutputStream(file))) {
            out.writeInt(4);
            for (int x : new int[] { -1, 1 }) {
                cell(out, x, 0, 0, 0, 0xff0000, 255, 0);
                cell(out, x, 1, 1, 0, 0xffffff, x == -1 ? 255 : 128, 1);
            }
        }
        Properties settings = new Properties();
        settings.setProperty("start", "0");
        settings.setProperty("width", "440");
        settings.setProperty("height", "440");
        settings.setProperty("groups", "0");
        StructureScene scene = new StructureScene();
        try (VoxelMesh mesh = VoxelMesh.load(file, props)) {
            Preview.require(mesh.cells(0, true) == 2 && mesh.backingFaces(0) == 2 && mesh.sampledFaces() == 10,
                "Opaque multiplier lost the glass layer or its backing");
            scene.prepare(settings, mesh);
            var cam = new Preview.Camera(0, 0, 0, Math.PI, 0, 20, 10, true, 300);
            p.render(scene, new Preview.Frame(cam, 0, 0, scene.layers(), 0));
            int full = p.rgb(176, 220), half = p.rgb(264, 220);
            Preview.require(Math.abs((full & 255) - 128) <= 1 && Math.abs((half & 255) - 64) <= 1
                && (half >> 16) > (full >> 16), "Expected PNG alpha multiplied by material opacity");
        }
        checkConnected(p, scene, settings, dir);
        p.result("glassChecks", 5);
    }

    private static void checkConnected(Preview p, StructureScene scene, Properties settings, Path dir) throws IOException {
        // Two windows have a diagonal neighbour. Only one shares its rigid transform.
        int[] colors = { 0xaabbff, 0x11bb33, 0x1199cc, 0x996622, 0xcc33bb };
        int upper = 0xabcdef;
        for (int i = 0; i < colors.length; i++) {
            BufferedImage tile = new BufferedImage(2, 2, BufferedImage.TYPE_INT_ARGB);
            for (int j = 0; j < 4; j++)
                tile.setRGB(j & 1, j >> 1, 0xff000000 | (i == 0 && j < 2 ? upper : colors[i]));
            ImageIO.write(tile, "png", dir.resolve("glass-" + (i + 1) + ".png").toFile());
        }
        Path props = dir.resolve("compact.properties"), file = dir.resolve("compact.bin");
        Files.writeString(props, "images=5\nimage.1=1\nimage.2=1\nimage.3=1\nimage.4=1\nimage.5=1\n"
            + "compact=1,2,3,4,5\nmaterials=3\nglass.1=1,1,-1,-1,-1,-1,-1,-1\n"
            + "glass.2=1,0,1,1,1,1,1,1\nglass.3=1,1,1,1,1,1,1,1\n");
        try (var out = new DataOutputStream(Files.newOutputStream(file))) {
            out.writeInt(10);
            for (int x : new int[] { 0, 4 }) {
                for (int j = 0; j < 4; j++) {
                    int rigid = (x == 0 && j == 3) ? 1 : 0;
                    for (int n : new int[] { x + (j & 1), j >> 1, 0, 1, 1, 1, 0, 0, rigid, 0xffffff, 255, 1 })
                        out.writeInt(n);
                }
            }
            cell(out, 8, 0, 0, 0, 0xffffff, 255, 2);
            cell(out, 10, 0, 0, 0, 0xffffff, 255, 3);
        }
        try (VoxelMesh mesh = VoxelMesh.load(file, props)) {
            scene.prepare(settings, mesh);
            for (int x : new int[] { 0, 4 }) {
                var cam = new Preview.Camera(x, 0, 0, 0, 0, 20, 2, true, 300);
                p.render(scene, new Preview.Frame(cam, 0, 0, scene.layers(), 0));
                Preview.require(p.rgb(165, 275) == colors[x == 0 ? 4 : 1] && p.rgb(275, 275) == colors[2]
                    && p.rgb(165, 165) == colors[3] && p.rgb(275, 165) == colors[0],
                    "Wrong Compact CTM quadrant or cross-rotor connection");
            }
            for (int x : new int[] { 8, 10 }) {
                var cam = new Preview.Camera(x, 0, .25, Math.PI, -Math.PI / 2, 20, 2, true, 300);
                p.render(scene, new Preview.Frame(cam, 0, 0, scene.layers(), 0));
                Preview.require(p.rgb(220, 220) == (x == 8 ? upper : colors[0]), "Wrong bottom-face texture orientation");
            }
        }
    }

    private static void cell(DataOutputStream out, int x, int z, int part, int group, int rgb, int alpha, int glass)
        throws IOException {
        for (int v : new int[] { x, 0, z, 1, 1, 1, part, group, group, rgb, alpha, glass }) out.writeInt(v);
    }
}
