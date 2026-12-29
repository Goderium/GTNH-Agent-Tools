import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.IntBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;

import org.lwjgl.BufferUtils;
import org.lwjgl.opengl.GL11;
import org.lwjgl.opengl.GL15;

/** Local-space geometry. The caller supplies the rigid transforms and pass order. */
final class VoxelMesh implements AutoCloseable {
    private static final int GROUPS = 256;
    private static final int BOX_WORDS = 12;
    private static final int SOLID_BYTES = 4 + 3 * Float.BYTES;
    private static final int GLASS_BYTES = SOLID_BYTES + 2 * Float.BYTES;
    // Outward CCW corners for -X, +X, -Y, +Y, -Z, +Z. Bits 0, 1, 2 select high X, Y, Z.
    private static final int[][] CORNERS = {
        { 0, 4, 6, 2 }, { 1, 3, 7, 5 }, { 0, 1, 5, 4 },
        { 2, 6, 7, 3 }, { 0, 2, 3, 1 }, { 4, 5, 7, 6 }
    };
    private static final float[] LIGHT = { .72f, .84f, .56f, 1f, .91f, .79f };

    // Each group has one opaque range and one glass range.
    private final int[] cells = new int[2 * GROUPS];
    private final int[] faces = new int[2 * GROUPS];
    private final long[] start = new long[2 * GROUPS];
    private final GlassAtlas atlas = new GlassAtlas();
    private final int[] backing = new int[GROUPS];
    private final int[] byPart = new int[2 * GROUPS];
    private int buffer;

    private static int batch(int group, boolean glass) {
        return 2 * group + (glass ? 1 : 0);
    }

    int cells(int group, boolean glass) {
        return group >= 0 && group < GROUPS ? cells[batch(group, glass)] : 0;
    }

    int faces(int group, boolean glass) {
        return group >= 0 && group < GROUPS ? faces[batch(group, glass)] : 0;
    }

    int backingFaces(int group) {
        return group >= 0 && group < GROUPS ? backing[group] : 0;
    }

    int partFaces(int part, boolean glass) {
        return part >= 0 && part < GROUPS ? byPart[batch(part, glass)] : 0;
    }

    int sampledFaces() { return atlas.sampledFaces(); }
    int compactFaces() { return atlas.compactFaces(); }

    static VoxelMesh load(Path path, Path materials) throws IOException {
        VoxelMesh mesh = new VoxelMesh();
        // Big-endian count, then x,y,z, width,height,depth, part,group,rigidId, RGB,alpha,glassId.
        byte[] data = Files.readAllBytes(path);
        IntBuffer boxes = ByteBuffer.wrap(data).asIntBuffer();
        if (!boxes.hasRemaining() || boxes.get(0) < 0
            || data.length != Integer.BYTES * (1L + BOX_WORDS * (long) boxes.get(0))) {
            throw new IOException("Invalid voxel box count");
        }
        try {
            if (boxes.get(0) > 0) {
                Builder builder = new Builder(boxes, mesh);
                if (builder.hasGlass) mesh.atlas.load(materials);
                builder.upload();
            }
            return mesh;
        } catch (IOException | RuntimeException | Error failure) {
            mesh.close();
            throw failure;
        }
    }

    /** The input is prefiltered and bounds-checked by the scene loader. No per-voxel objects. */
    private static final class Builder {
        final IntBuffer boxes;
        final VoxelMesh mesh;
        final int[] first = new int[2 * GROUPS + 1];
        final long[] order;
        final int[] offsets;
        final int strideY, strideZ, minX, minY, minZ;
        final int[] grid;
        boolean hasGlass;
        long uploaded;

        Builder(IntBuffer boxes, VoxelMesh mesh) throws IOException {
            this.boxes = boxes;
            this.mesh = mesh;
            int[] min = { Integer.MAX_VALUE, Integer.MAX_VALUE, Integer.MAX_VALUE };
            int[] max = { Integer.MIN_VALUE, Integer.MIN_VALUE, Integer.MIN_VALUE };
            for (int i = 1; i < boxes.limit(); i += BOX_WORDS) {
                int layer = boxes.get(i + 11);
                if (layer < 0 || layer > 255) throw new IOException("Invalid glass material");
                hasGlass |= layer != 0;
                int b = batch(boxes.get(i + 7), layer != 0);
                mesh.cells[b] += boxes.get(i + 3) * boxes.get(i + 4) * boxes.get(i + 5);
                for (int axis = 0; axis < 3; axis++) {
                    int start = boxes.get(i + axis);
                    min[axis] = Math.min(min[axis], start);
                    max[axis] = Math.max(max[axis], start + boxes.get(i + 3 + axis));
                }
            }
            for (int b = 0; b < mesh.cells.length; b++) first[b + 1] = first[b] + mesh.cells[b];
            order = new long[first[mesh.cells.length]];
            int[] cursor = first.clone();
            // A one-cell empty border lets all six neighbor lookups use linear offsets.
            strideY = max[0] - min[0] + 2;
            strideZ = strideY * (max[1] - min[1] + 2);
            minX = min[0] - 1;
            minY = min[1] - 1;
            minZ = min[2] - 1;
            offsets = new int[] { -1, 1, -strideY, strideY, -strideZ, strideZ };
            grid = new int[strideZ * (max[2] - min[2] + 2)];
            for (int i = 1; i < boxes.limit(); i += BOX_WORDS) {
                int layer = boxes.get(i + 11);
                int b = batch(boxes.get(i + 7), layer != 0);
                // Zero is air. The low byte is zero for solids, or a glass material independent of alpha.
                int id = ((boxes.get(i + 8) + 1) << 8) | layer;
                int start = index(boxes.get(i), boxes.get(i + 1), boxes.get(i + 2));
                for (int z = 0; z < boxes.get(i + 5); z++) {
                    for (int y = 0; y < boxes.get(i + 4); y++) {
                        int row = start + z * strideZ + y * strideY;
                        for (int x = 0; x < boxes.get(i + 3); x++) {
                            if (grid[row + x] != 0) throw new IOException("Overlapping voxel boxes");
                            grid[row + x] = id;
                            order[cursor[b]++] = ((long) (row + x) << 32) | i;
                        }
                    }
                }
            }
        }

        int index(int x, int y, int z) {
            return (x - minX) + (y - minY) * strideY + (z - minZ) * strideZ;
        }

        void upload() throws IOException {
            long total = 0;
            for (int b = 0; b < mesh.cells.length; b++) {
                // The workbench repacks boxes into Z runs. Keep the blend order identical for the same cells.
                Arrays.sort(order, first[b], first[b + 1]);
                mesh.start[b] = total;
                visit(b, null);
                total += (long) mesh.faces[b] * 4 * ((b & 1) == 0 ? SOLID_BYTES : GLASS_BYTES);
            }
            int previous = GL11.glGetInteger(GL15.GL_ARRAY_BUFFER_BINDING);
            int buffer = GL15.glGenBuffers();
            try {
                GL15.glBindBuffer(GL15.GL_ARRAY_BUFFER, buffer);
                GL15.glBufferData(GL15.GL_ARRAY_BUFFER, total, GL15.GL_STATIC_DRAW);
                ByteBuffer chunk = BufferUtils.createByteBuffer((int) Math.min(total, 512 * 1024));
                for (int b = 0; b < mesh.cells.length; b++) visit(b, chunk);
                if (chunk.position() != 0) flush(chunk);
                if (uploaded != total) throw new IOException("Incomplete voxel buffer");
                int error = GL11.glGetError();
                if (error != GL11.GL_NO_ERROR) throw new IOException("Voxel upload GL error " + error);
                mesh.buffer = buffer;
            } finally {
                GL15.glBindBuffer(GL15.GL_ARRAY_BUFFER, previous);
                if (mesh.buffer == 0) GL15.glDeleteBuffers(buffer);
            }
        }

        void flush(ByteBuffer chunk) {
            chunk.flip();
            GL15.glBufferSubData(GL15.GL_ARRAY_BUFFER, uploaded, chunk);
            uploaded += chunk.remaining();
            chunk.clear();
        }

        // Count first, then stream into an exactly sized VBO without keeping a full CPU copy.
        void visit(int b, ByteBuffer chunk) {
            boolean glass = (b & 1) != 0;
            for (int j = first[b]; j < first[b + 1]; j++) {
                int cell = (int) (order[j] >>> 32), i = (int) order[j], id = grid[cell];
                for (int f = 0; f < 6; f++) {
                    int other = grid[cell + offsets[f]];
                    boolean sameRigid = (other >>> 8) == (id >>> 8);
                    int material = id & 255;
                    if (sameRigid && ((other & 255) == 0 || (other == id && mesh.atlas.cullSame(material)))) continue;
                    if (chunk == null) {
                        mesh.faces[b]++;
                        mesh.byPart[batch(boxes.get(i + 6), glass)]++;
                        if (!glass && sameRigid) mesh.backing[b / 2]++;
                    } else {
                        if (chunk.remaining() < 4 * (glass ? GLASS_BYTES : SOLID_BYTES)) flush(chunk);
                        int x = cell % strideY + minX, y = cell % strideZ / strideY + minY, z = cell / strideZ + minZ;
                        int tile = glass ? mesh.atlas.tile(material, f, grid, offsets, cell) : -1;
                        face(chunk, x, y, z, f, boxes.get(i + 9), boxes.get(i + 10), material, tile);
                    }
                }
            }
        }

        void face(ByteBuffer out, int x, int y, int z, int f, int rgb, int alpha, int material, int tile) {
            float light = tile > 0 ? 1 : LIGHT[f];
            if (tile > 0) rgb = 0xffffff;
            byte r = (byte) Math.round((rgb >> 16 & 255) * light);
            byte g = (byte) Math.round((rgb >> 8 & 255) * light);
            byte b = (byte) Math.round((rgb & 255) * light);
            for (int corner : CORNERS[f]) {
                if (tile >= 0) mesh.atlas.uv(out, material, tile, f, corner);
                out.put(r).put(g).put(b).put((byte) alpha);
                out.putFloat(x - .5f + (corner & 1));
                out.putFloat(y - .5f + (corner >> 1 & 1));
                out.putFloat(z - .5f + (corner >> 2));
            }
        }
    }

    void solid(int group) { draw(group, false); }
    void glass(int group) { draw(group, true); }

    private void draw(int group, boolean glass) {
        if (buffer == 0 || faces(group, glass) == 0) return;
        int b = batch(group, glass);
        GL11.glPushAttrib(GL11.GL_ALL_ATTRIB_BITS);
        GL11.glPushClientAttrib(GL11.GL_CLIENT_VERTEX_ARRAY_BIT);
        try {
            if (glass) {
                GL11.glEnable(GL11.GL_TEXTURE_2D);
                atlas.bind();
                GL11.glTexEnvi(GL11.GL_TEXTURE_ENV, GL11.GL_TEXTURE_ENV_MODE, GL11.GL_MODULATE);
            } else {
                GL11.glDisable(GL11.GL_TEXTURE_2D);
            }
            GL11.glDisable(GL11.GL_LIGHTING);
            GL11.glDisable(GL11.GL_ALPHA_TEST);
            GL11.glEnable(GL11.GL_CULL_FACE);
            GL11.glFrontFace(GL11.GL_CCW);
            GL11.glCullFace(GL11.GL_BACK);
            GL11.glEnable(GL11.GL_DEPTH_TEST);
            GL11.glDepthFunc(GL11.GL_LEQUAL);
            GL11.glDepthMask(!glass);
            if (glass) {
                GL11.glBlendFunc(GL11.GL_SRC_ALPHA, GL11.GL_ONE_MINUS_SRC_ALPHA);
                GL11.glEnable(GL11.GL_BLEND);
            } else {
                GL11.glDisable(GL11.GL_BLEND);
            }
            GL15.glBindBuffer(GL15.GL_ARRAY_BUFFER, buffer);
            if (glass) {
                GL11.glInterleavedArrays(GL11.GL_T2F_C4UB_V3F, GLASS_BYTES, start[b]);
            } else {
                GL11.glInterleavedArrays(GL11.GL_C4UB_V3F, 0, start[b]);
            }
            GL11.glDrawArrays(GL11.GL_QUADS, 0, faces[b] * 4);
        } finally {
            GL11.glPopClientAttrib();
            GL11.glPopAttrib();
        }
    }

    public void close() {
        atlas.close();
        if (buffer != 0) {
            GL15.glDeleteBuffers(buffer);
            buffer = 0;
        }
    }
}
