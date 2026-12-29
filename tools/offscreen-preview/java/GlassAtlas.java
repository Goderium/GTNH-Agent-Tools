import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Properties;

import javax.imageio.ImageIO;

import org.lwjgl.BufferUtils;
import org.lwjgl.opengl.GL11;

/** Glass tiles are local to the project. Only the immutable mesh needs to look up neighbours. */
final class GlassAtlas implements AutoCloseable {
    // Outward normals -X, +X, -Y, +Y, -Z, +Z. Compact replacements mirror the top UVs onto the bottom.
    private static final int[] RIGHT = { 5, 4, 1, 1, 0, 1 }, DOWN = { 2, 2, 5, 5, 2, 2 };
    private final boolean[] cullSame = new boolean[256], connected = new boolean[256];
    private final boolean[] replacement = new boolean[256];
    private final int[][] faces = new int[256][6];
    private final int[] patterns = new int[256];
    private int texture, columns, rows, pitch;
    private int sampledFaces, compactFaces;

    int sampledFaces() { return sampledFaces; }
    int compactFaces() { return compactFaces; }
    boolean cullSame(int id) { return cullSame[id]; }

    // Ordinary flat-colour faces use the white slot and their existing per-vertex colour.
    void load(Path file) throws IOException {
        Properties p = new Properties();
        if (file != null) {
            try (var reader = Files.newBufferedReader(file)) {
                p.load(reader);
            }
        }
        int materials = Integer.parseInt(p.getProperty("materials", "0"));
        for (int i = 1; i <= materials; i++) {
            int[] data = numbers(p.getProperty("glass." + i));
            cullSame[i] = data[0] != 0;
            replacement[i] = data[1] != 0;
            System.arraycopy(data, 2, faces[i], 0, 6);
            connected[i] = faces[i][0] == -1;
        }
        int count = Integer.parseInt(p.getProperty("images", "0"));
        List<BufferedImage> images = new ArrayList<>();
        images.add(swatch(0xffffff));
        for (int i = 1; i <= count; i++) {
            Path path = file.resolveSibling("glass-" + i + ".png");
            BufferedImage img = ImageIO.read(path.toFile());
            int tiles = Integer.parseInt(p.getProperty("image." + i));
            if (img == null || img.getWidth() != img.getHeight() || img.getWidth() > 2048 || img.getWidth() % tiles != 0)
                throw new IOException("Invalid glass PNG " + i);
            int size = img.getWidth() / tiles;
            images.add(resize(img, size, Math.min(size, 128)));
        }
        if (p.containsKey("compact")) {
            int[] tiles = numbers(p.getProperty("compact"));
            var variants = new HashMap<Integer, Integer>();
            for (int mask = 0; mask < 256; mask++) {
                int key = pattern(mask);
                if (!variants.containsKey(key)) {
                    variants.put(key, images.size());
                    images.add(compose(images, tiles, key));
                }
                patterns[mask] = variants.get(key);
            }
        }
        upload(images);
    }

    private static int[] numbers(String line) {
        return Arrays.stream(line.split(",")).mapToInt(Integer::parseInt).toArray();
    }

    private static BufferedImage swatch(int rgb) {
        BufferedImage image = new BufferedImage(1, 1, BufferedImage.TYPE_INT_ARGB);
        image.setRGB(0, 0, 0xff000000 | rgb);
        return image;
    }

    private static BufferedImage resize(BufferedImage source, int side, int size) {
        if (size == source.getWidth()) return source;
        BufferedImage tile = new BufferedImage(size, size, BufferedImage.TYPE_INT_ARGB);
        for (int y = 0; y < size; y++) {
            for (int x = 0; x < size; x++) {
                tile.setRGB(x, y, source.getRGB(x * side / size, y * side / size));
            }
        }
        return tile;
    }

    // Left, lower left, bottom, lower right, right, upper right, top, upper left.
    static int pattern(int mask) {
        int result = 0;
        for (int corner = 0; corner < 4; corner++) {
            int h = (corner & 1) == 0 ? 0 : 4, v = (corner & 2) == 0 ? 6 : 2;
            int diagonal = h == 0 && v == 6 ? 7 : (h + v) / 2;
            boolean x = (mask & (1 << h)) != 0, y = (mask & (1 << v)) != 0;
            int tile = x && y ? ((mask & (1 << diagonal)) != 0 ? 1 : 4) : x ? 3 : y ? 2 : 0;
            result |= tile << (3 * corner);
        }
        return result;
    }

    private static BufferedImage compose(List<BufferedImage> images, int[] tiles, int key) {
        int size = images.get(tiles[0]).getWidth();
        BufferedImage tile = new BufferedImage(size, size, BufferedImage.TYPE_INT_ARGB);
        for (int y = 0; y < size; y++) {
            for (int x = 0; x < size; x++) {
                int corner = (y < size / 2 ? 0 : 2) + (x < size / 2 ? 0 : 1);
                int index = (key >> (3 * corner)) & 7;
                tile.setRGB(x, y, images.get(tiles[index]).getRGB(x, y));
            }
        }
        return tile;
    }

    private void upload(List<BufferedImage> images) throws IOException {
        int size = images.stream().mapToInt(BufferedImage::getWidth).max().orElseThrow();
        columns = (int) Math.ceil(Math.sqrt(images.size()));
        rows = (images.size() + columns - 1) / columns;
        // Duplicate edge texels so UVs can cover a full square without bleeding into the next tile.
        pitch = size + 2;
        int width = columns * pitch, height = rows * pitch;
        if (Math.max(width, height) > GL11.glGetInteger(GL11.GL_MAX_TEXTURE_SIZE))
            throw new IOException("Glass atlas exceeds GL_MAX_TEXTURE_SIZE");
        ByteBuffer pixels = BufferUtils.createByteBuffer(width * height * 4);
        for (int i = 0; i < images.size(); i++) {
            BufferedImage tile = images.get(i);
            int side = tile.getWidth();
            for (int y = 0; y < pitch; y++) {
                pixels.position(((i / columns * pitch + y) * width + i % columns * pitch) * 4);
                int ty = Math.min(size - 1, Math.max(0, y - 1)) * side / size;
                for (int x = 0; x < pitch; x++) {
                    int tx = Math.min(size - 1, Math.max(0, x - 1)) * side / size;
                    int p = tile.getRGB(tx, ty);
                    pixels.put((byte) (p >> 16)).put((byte) (p >> 8)).put((byte) p).put((byte) (p >>> 24));
                }
            }
        }
        pixels.rewind();
        int old = GL11.glGetInteger(GL11.GL_TEXTURE_BINDING_2D);
        texture = GL11.glGenTextures();
        try {
            bind();
            GL11.glTexImage2D(GL11.GL_TEXTURE_2D, 0, GL11.GL_RGBA8, width, height,
                0, GL11.GL_RGBA, GL11.GL_UNSIGNED_BYTE, pixels);
            GL11.glTexParameteri(GL11.GL_TEXTURE_2D, GL11.GL_TEXTURE_MIN_FILTER, GL11.GL_NEAREST);
            GL11.glTexParameteri(GL11.GL_TEXTURE_2D, GL11.GL_TEXTURE_MAG_FILTER, GL11.GL_NEAREST);
            int error = GL11.glGetError();
            if (error != GL11.GL_NO_ERROR) throw new IOException("Glass atlas upload GL error " + error);
        } finally {
            GL11.glBindTexture(GL11.GL_TEXTURE_2D, old);
        }
    }

    int tile(int material, int f, int[] grid, int[] offsets, int cell) {
        int slot = faces[material][f];
        if (slot == 0) return 0;
        sampledFaces++;
        if (slot > 0) return slot;
        compactFaces++;
        int r = offsets[RIGHT[f]], d = offsets[DOWN[f]], mask = 0;
        int rigid = grid[cell] >>> 8;
        for (int bit = 0; bit < 8; bit++) {
            int delta = switch (bit) {
                case 0 -> -r;
                case 1 -> d - r;
                case 2 -> d;
                case 3 -> d + r;
                case 4 -> r;
                case 5 -> r - d;
                case 6 -> -d;
                default -> -d - r;
            };
            int other = grid[cell + delta];
            if ((other >>> 8) == rigid && connected[other & 255]) mask |= 1 << bit;
        }
        return patterns[mask];
    }

    private float coordinate(int corner, int direction) {
        return ((corner >> (direction / 2)) & 1) == (direction & 1) ? pitch - 1 : 1;
    }

    void uv(ByteBuffer dest, int material, int slot, int f, int corner) {
        int down = f == 2 && !replacement[material] ? 4 : DOWN[f];
        float u = slot == 0 ? pitch * .5f : coordinate(corner, RIGHT[f]);
        float v = slot == 0 ? pitch * .5f : coordinate(corner, down);
        float x = (slot % columns * pitch + u) / (columns * pitch);
        float y = (slot / columns * pitch + v) / (rows * pitch);
        dest.putFloat(x).putFloat(y);
    }

    void bind() {
        GL11.glBindTexture(GL11.GL_TEXTURE_2D, texture);
    }

    public void close() {
        if (texture != 0) {
            GL11.glDeleteTextures(texture);
            texture = 0;
        }
    }
}
