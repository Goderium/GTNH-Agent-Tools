import java.util.List;

// The preview reads the method bodies without loading a game client.
class ExampleMachine {
    private boolean active;
    private int stored;

    String[] getInfoData() {
        return new String[] {active ? "Running" : "Idle", "Stored: " + stored};
    }

    void getWailaBody(Object stack, List<String> tips, Accessor accessor, Object config) {
        tips.add(accessor.getNBTData().getBoolean("active") ? "Running" : "Idle");
        tips.add("Stored: " + accessor.getNBTData().getInteger("stored"));
    }

    interface Accessor {
        Tag getNBTData();
    }

    interface Tag {
        boolean getBoolean(String key);
        int getInteger(String key);
    }
}
