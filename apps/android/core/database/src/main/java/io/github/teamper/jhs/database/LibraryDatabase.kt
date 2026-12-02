package io.github.teamper.jhs.database

import android.content.Context
import androidx.room.*
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.execSQL
import kotlinx.coroutines.flow.Flow

@Entity(
    tableName = "works",
    indices = [Index("number"), Index("modified", "position"), Index("released", "position"), Index("sortNumber", "position")],
)
data class WorkRow(
    @PrimaryKey(autoGenerate = true) val position: Long = 0,
    val value: String,
    val number: String?,
    val sortNumber: String?,
    val search: String,
    val modified: Long?,
    val released: String?,
    val flags: Int,
    val collectionMembership: String,
    val note: String,
    val rating: Int?,
)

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

    @RawQuery
    suspend fun search(query: RoomRawQuery): List<WorkRow>

    @RawQuery(observedEntities = [WorkRow::class])
    fun observeSearch(query: RoomRawQuery): Flow<List<WorkRow>>

    @Query("SELECT COUNT(*) FROM works")
    fun observeCount(): Flow<Int>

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
