package io.github.teamper.jhs.database

import android.content.Context
import androidx.room.*
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.execSQL
import kotlinx.coroutines.flow.Flow

// The cross-page selector only needs the identity and the same ordering as the wall.
interface LibraryRank {
    val position: Long
    val number: String?
    val sortNumber: String?
    val modified: Long?
    val released: String?
}

data class WorkValue(val position: Long, val value: String)

data class RankedNumber(
    override val position: Long,
    override val number: String,
    override val sortNumber: String?,
    override val modified: Long?,
    override val released: String?,
) : LibraryRank

@Entity(
    tableName = "works",
    indices = [Index("number"), Index("modified", "position"), Index("released", "position"), Index("sortNumber", "position")],
)
data class WorkRow(
    @PrimaryKey(autoGenerate = true) override val position: Long = 0,
    val value: String,
    override val number: String?,
    override val sortNumber: String?,
    val search: String,
    override val modified: Long?,
    override val released: String?,
    val flags: Int,
    val collectionMembership: String,
    val note: String,
    val rating: Int?,
) : LibraryRank

// A rating is its own V4 domain. Never insert these virtual rows into the works table.
internal const val ORPHAN_RATINGS = """
    FROM json_each((SELECT value FROM jhs_values WHERE [key] = 'personal_ratings')) AS j
    WHERE NOT EXISTS (SELECT 1 FROM works WHERE number = j.[key])
"""

data class RatingRow(val number: String, val rating: Int, val updatedAt: String)

@Entity(tableName = "jhs_values")
data class DomainRow(@PrimaryKey val key: String, val value: String)

@Entity(tableName = "operations", indices = [Index("createdAt")])
data class OperationRow(
    @PrimaryKey val id: String,
    val label: String,
    val createdAt: String,
    val changes: String,
    val undone: Boolean = false,
)

@Dao
interface LibraryDao {
    @Query("SELECT * FROM works ORDER BY position")
    suspend fun works(): List<WorkRow>

    @Query("SELECT position, value FROM works WHERE position > :after ORDER BY position LIMIT 500")
    suspend fun workValues(after: Long): List<WorkValue>

    @RawQuery
    suspend fun search(query: RoomRawQuery): List<WorkRow>

    @RawQuery
    suspend fun ratingOnly(query: RoomRawQuery): List<RatingRow>

    @RawQuery
    suspend fun rankedNumbers(query: RoomRawQuery): List<RankedNumber>

    @RawQuery
    suspend fun count(query: RoomRawQuery): Int

    @RawQuery
    suspend fun collectionIds(query: RoomRawQuery): List<String>

    @Query("SELECT * FROM works WHERE number IN (:numbers) ORDER BY position")
    suspend fun byNumbers(numbers: List<String>): List<WorkRow>

    @Upsert
    suspend fun putWork(row: WorkRow)

    @Insert
    suspend fun insertWorks(rows: List<WorkRow>)

    @Query("DELETE FROM works WHERE position = :position")
    suspend fun deleteWork(position: Long)

    @Query("DELETE FROM works")
    suspend fun clearWorks()

    @Query("SELECT * FROM jhs_values")
    suspend fun domains(): List<DomainRow>

    @Query("SELECT * FROM jhs_values WHERE [key] IN (:keys)")
    suspend fun selectedDomains(keys: List<String>): List<DomainRow>

    // Keep the existing SQLite TEXT representation without a large UTF-16 JNI conversion.
    @Query("SELECT CAST(value AS BLOB) FROM jhs_values WHERE [key] = :key")
    suspend fun domainBytes(key: String): ByteArray?

    @Query("INSERT OR REPLACE INTO jhs_values ([key], value) VALUES (:key, CAST(:value AS TEXT))")
    suspend fun putDomainBytes(key: String, value: ByteArray)

    @Query("""
        UPDATE jhs_values SET value = json_set(value, '$.pending', NULL,
            '$.confirmed', json(:confirmed), '$.lastSuccessAt', :at)
        WHERE [key] = :key AND json_extract(value, '$.pending.name') = :name
    """)
    suspend fun confirmUpload(key: String, name: String, confirmed: String, at: Long): Int

    @Query("SELECT value FROM jhs_values WHERE [key] = :key")
    suspend fun domain(key: String): String?

    @Query("SELECT * FROM jhs_values WHERE [key] IN (:keys)")
    fun observeDomains(keys: List<String>): Flow<List<DomainRow>>

    @Upsert
    suspend fun putDomains(rows: List<DomainRow>)

    @Query("DELETE FROM jhs_values WHERE [key] IN (:keys)")
    suspend fun deleteDomains(keys: List<String>)

    @Query("SELECT * FROM operations ORDER BY createdAt DESC, rowid DESC LIMIT 100")
    suspend fun operations(): List<OperationRow>

    @Query("SELECT * FROM operations ORDER BY createdAt DESC, rowid DESC LIMIT 100")
    fun observeOperations(): Flow<List<OperationRow>>

    @Query("SELECT * FROM operations WHERE id = :id")
    suspend fun operation(id: String): OperationRow?

    @Upsert
    suspend fun putOperation(row: OperationRow)
}

@Database(entities = [WorkRow::class, DomainRow::class, OperationRow::class], version = 1)
abstract class LibraryDatabase : RoomDatabase() {
    abstract fun library(): LibraryDao

    companion object {
        private val fts = object : Callback() {
            override fun onCreate(connection: SQLiteConnection) {
                for (statement in searchSchema) connection.execSQL(statement)
            }
        }

        private val searchSchema = listOf(
            "CREATE VIRTUAL TABLE works_fts USING fts5(search, content='works', content_rowid='position', tokenize='trigram')",
            """CREATE TRIGGER works_fts_insert AFTER INSERT ON works BEGIN
                INSERT INTO works_fts(rowid, search) VALUES (new.position, new.search);
            END""",
            """CREATE TRIGGER works_fts_delete AFTER DELETE ON works BEGIN
                INSERT INTO works_fts(works_fts, rowid, search) VALUES ('delete', old.position, old.search);
            END""",
            """CREATE TRIGGER works_fts_update AFTER UPDATE OF search ON works WHEN old.search <> new.search BEGIN
                INSERT INTO works_fts(works_fts, rowid, search) VALUES ('delete', old.position, old.search);
                INSERT INTO works_fts(rowid, search) VALUES (new.position, new.search);
            END""",
        )

        fun open(context: Context, name: String = "jhs-native.sqlite"): LibraryDatabase =
            Room.databaseBuilder(context.applicationContext, LibraryDatabase::class.java, name)
                .setDriver(BundledSQLiteDriver()).addCallback(fts).build()

        fun inMemory(context: Context): LibraryDatabase =
            Room.inMemoryDatabaseBuilder(context.applicationContext, LibraryDatabase::class.java)
                .setDriver(BundledSQLiteDriver()).addCallback(fts).build()
    }
}
